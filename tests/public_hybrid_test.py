import importlib.util
import pathlib
import unittest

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

if __name__=="__main__": unittest.main()
