import importlib.util
import pathlib
import unittest
import tempfile
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("public_hybrid",pathlib.Path(__file__).resolve().parents[1]/"tools/public_hybrid.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class PublicHybridTest(unittest.TestCase):
    def test_online_idle_dedicated_runner(self):
        r={"name":"DANNYPC","status":"online","os":"Windows","busy":False,
           "labels":[{"name":x} for x in ("self-hosted","Windows","X64","mrt-public-pc")]}
        self.assertTrue(m.ready_runner([r]))
        for k,v in (("busy",True),("status","offline"),("labels",r["labels"][:-1])):
            self.assertFalse(m.ready_runner([{**r,k:v}]))
        self.assertFalse(m.ready_runner([]))
    def test_metadata(self):
        meta={"sha":"a"*40,"run":"12","attempt":"1","vc":123,"vn":"2026.12.01-0100"}
        self.assertEqual(m.checked_meta(meta,"a"*40,"12","1"),meta)
        with self.assertRaises(RuntimeError):
            m.checked_meta(meta,"a"*40,"13","1")
        with self.assertRaises(RuntimeError):
            m.checked_meta({**meta,"vn":"2026.12.01-0100-dev"},"a"*40,"12","1")

    def test_verifier_pins_required_sdk_and_rejects_wrong_certificate(self):
        import hashlib
        import subprocess
        cert=b"sample test certificate bytes"
        expected=hashlib.sha256(cert).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            sdk=pathlib.Path(tmp)
            for version in ("34.0.0","37.0.0"):
                directory=sdk/"build-tools"/version
                directory.mkdir(parents=True)
                for name in ("apksigner","aapt"):
                    (directory/name).touch()
            def checked(args, **kwargs):
                if args[0]=="keytool": return cert
                self.assertEqual(pathlib.Path(args[0]).parent.name,"34.0.0")
                if pathlib.Path(args[0]).name=="apksigner":
                    self.assertEqual(args[1:3],["verify","--print-certs"])
                    return "Signer #1 certificate SHA-256 digest: "+expected+"\n"
                return "package: name='sg.mrttracker.app' versionCode='123' versionName='2026.12.02-2230'\n"
            with patch.dict(m.os.environ,{"ANDROID_HOME":str(sdk),"VC":"123","VN":"2026.12.02-2230"}):
                with patch.object(m.subprocess,"check_output",side_effect=checked):
                    m.verify("test.apk")
                for bad in ("Signer #1 certificate SHA-256 digest: "+"0"*64,"", "Signer #1 certificate SHA-256 digest: "+expected+"\nSigner #2 certificate SHA-256 digest: "+expected):
                    with patch.object(m.subprocess,"check_output",side_effect=lambda args,**kw: cert if args[0]=="keytool" else bad):
                        with self.assertRaisesRegex(RuntimeError,"APK signer mismatch"):
                            m.verify("test.apk")
                with patch.object(m.subprocess,"check_output",side_effect=subprocess.CalledProcessError(1,"apksigner")):
                    with self.assertRaises(subprocess.CalledProcessError):
                        m.verify("test.apk")
                (sdk/"build-tools"/"34.0.0"/"apksigner").unlink()
                with self.assertRaisesRegex(RuntimeError,"Required Android Build Tools"):
                    m.verify("test.apk")

if __name__=="__main__": unittest.main()
