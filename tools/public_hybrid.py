"""Public APK-only PC handoff; never routes releases or pull requests to the PC."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.request
import zipfile

REPO = "dannyiswandyy/Mrt-app"
WORKFLOW = "public-pc-compile.yml"
ROOT = Path.cwd()
PROJECT = ROOT / "mrt-tracker-app"

def output(ready):
    with open(os.environ["GITHUB_OUTPUT"],"a",encoding="utf-8") as f:
        f.write("ready="+str(bool(ready)).lower()+"\n")

def api(path, token, body=None):
    req=urllib.request.Request("https://api.github.com/repos/"+REPO+path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization":"Bearer "+token,"Accept":"application/vnd.github+json",
                 "X-GitHub-Api-Version":"2022-11-28","User-Agent":"MRT-Public-Hybrid","Content-Type":"application/json"})
    with urllib.request.urlopen(req,timeout=8) as r:
        raw=r.read()
        return json.loads(raw) if raw else {}

def ready_runner(rows):
    return any(r.get("name")=="DANNYPC" and r.get("status")=="online" and r.get("busy") is False
        and r.get("os","").lower()=="windows"
        and {"self-hosted","windows","x64","mrt-public-pc"} <= {x.get("name","").lower() for x in r.get("labels",[])} for r in rows)

def select():
    token=os.environ.get("RUNNER_STATUS_TOKEN","").strip()
    ready=False
    if token and os.environ.get("GITHUB_REPOSITORY")==REPO:
        try:
            ready=ready_runner(api("/actions/runners?per_page=100",token).get("runners",[]))
        except (OSError,ValueError,TypeError):
            pass
    print("DANNYPC selected" if ready else "Cloud selected: PC unavailable or status not verified")
    output(ready)

def pack():
    meta={"sha":os.environ["GITHUB_SHA"],"run":os.environ["GITHUB_RUN_ID"],
          "attempt":os.environ["GITHUB_RUN_ATTEMPT"],"vc":int(os.environ["VC"]),"vn":os.environ["VN"]}
    with zipfile.ZipFile("pc-input.zip","w",zipfile.ZIP_DEFLATED) as z:
        z.writestr("metadata.json",json.dumps(meta))
        for p in PROJECT.rglob("*"):
            if p.is_file() and not set(p.relative_to(PROJECT).parts)&{".gradle","build","local.properties"}:
                z.write(p,"project/"+p.relative_to(PROJECT).as_posix())

def matching(rows,title):
    return next((r for r in rows if r.get("display_title")==title and r.get("event")=="workflow_dispatch"),None)

def handoff():
    token=os.environ["GH_TOKEN"]
    run,attempt=os.environ["GITHUB_RUN_ID"],os.environ["GITHUB_RUN_ATTEMPT"]
    title=f"Public PC compile {run}-{attempt}"
    query=f"/actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&per_page=30"
    child=None
    accepted=False
    try:
        api(f"/actions/workflows/{WORKFLOW}/dispatches",token,{"ref":"main","inputs":{
            "source_sha":os.environ["GITHUB_SHA"],"parent_run":run,"parent_attempt":attempt}})
        start=time.monotonic()
        began=None
        while time.monotonic()-start<225:
            if child is None:
                candidate=matching(api(query,token).get("workflow_runs",[]),title)
                if candidate: child=candidate["id"]
                elif time.monotonic()-start>40: break
            if child is not None:
                state=api(f"/actions/runs/{child}",token)
                if state["status"]=="completed":
                    if state.get("conclusion")=="success":
                        subprocess.run(["gh","run","download",str(child),"--repo",REPO,
                            "-n","public-pc-apk","-D","pc-result"],check=True,timeout=35)
                        accepted=Path("pc-result/mrt-tracker.apk").is_file()
                    break
                if state["status"]=="in_progress" and began is None: began=time.monotonic()
                if began is None and time.monotonic()-start>45: break
                if began is not None and time.monotonic()-began>165: break
            time.sleep(5)
    except (OSError,ValueError,KeyError,subprocess.SubprocessError):
        print("PC handoff unavailable")
    finally:
        if not accepted:
            try:
                if child is None:
                    candidate=matching(api(query,token).get("workflow_runs",[]),title)
                    child=candidate["id"] if candidate else None
                if child is not None: api(f"/actions/runs/{child}/cancel",token,{})
            except (OSError,ValueError,KeyError):
                print("PC cancellation not confirmed; child cannot publish")
        output(accepted)
        print("PC artifact received" if accepted else "Cloud fallback selected")

def checked_meta(meta,sha,run,attempt):
    if (meta.get("sha"),meta.get("run"),meta.get("attempt"))!=(sha,run,attempt):
        raise RuntimeError("Incorrect source or parent run")
    if not re.fullmatch(r"[0-9a-f]{40}",sha) or not re.fullmatch(r"\d+",run) or not re.fullmatch(r"\d+",attempt):
        raise RuntimeError("Invalid identifiers")
    if not isinstance(meta.get("vc"),int) or meta["vc"]<=0 or not re.fullmatch(r"\d{4}\.\d{2}\.\d{2}-\d{4}",meta.get("vn","")):
        raise RuntimeError("Invalid public version")
    return meta

def compile_pc():
    if os.name!="nt" or os.environ.get("GITHUB_REPOSITORY")!=REPO:
        raise RuntimeError("Public Windows runner required")
    sha=os.environ["EXPECTED_SHA"]
    if subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()!=sha:
        raise RuntimeError("Wrong source revision")
    if PROJECT.exists(): shutil.rmtree(PROJECT)
    with zipfile.ZipFile("pc-input/pc-input.zip") as z:
        meta=checked_meta(json.loads(z.read("metadata.json")),sha,os.environ["PARENT_RUN"],os.environ["PARENT_ATTEMPT"])
        for name in z.namelist():
            if name=="metadata.json": continue
            parts=name.split("/")
            if len(parts)<2 or parts[0]!="project" or any(x in ("",".","..") or "\\" in x or ":" in x for x in parts):
                raise RuntimeError("Invalid archive path")
            dst=PROJECT/Path(*parts[1:])
            dst.parent.mkdir(parents=True,exist_ok=True)
            dst.write_bytes(z.read(name))
    key=ROOT/"signing/mrt-tracker.jks"
    if not key.is_file(): raise RuntimeError("Missing public signing key")
    env=os.environ.copy()
    env.update({"ORG_GRADLE_PROJECT_vc":str(meta["vc"]),"ORG_GRADLE_PROJECT_vn":meta["vn"],
        "ORG_GRADLE_PROJECT_channel":"beta","ORG_GRADLE_PROJECT_updateRepo":REPO,"ORG_GRADLE_PROJECT_ks":str(key)})
    gradle=shutil.which("gradle.bat") or shutil.which("gradle")
    if not gradle: raise RuntimeError("Gradle unavailable")
    cmd=subprocess.list2cmdline([gradle,"-p",str(PROJECT),"assembleRelease","--daemon","--parallel","--build-cache","--configuration-cache"])
    subprocess.run(["cmd.exe","/d","/s","/c",'"'+cmd+'"'],env=env,check=True,timeout=360)
    Path("pc-result").mkdir(exist_ok=True)
    shutil.copyfile(PROJECT/"app/build/outputs/apk/release/app-release.apk","pc-result/mrt-tracker.apk")

def verify(apk):
    sdk=Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or "")
    # Match the build-tools version already required by build-android.yml.
    # Newer apksigner releases change the human-readable certificate format.
    # Do not silently select a different version or bypass signature verification.
    tools=sdk/"build-tools"/"34.0.0"
    signer=tools/"apksigner"
    aapt=tools/"aapt"
    if not signer.is_file() or not aapt.is_file():
        raise RuntimeError("Required Android Build Tools 34.0.0 missing; refusing release")
    print("Verifying public APK with Android Build Tools 34.0.0",flush=True)
    sig=subprocess.check_output([str(signer),"verify","--print-certs",apk],text=True)
    digests=[x.replace(":","").lower() for x in re.findall(r"(?im)^\s*Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$",sig)]
    cert=subprocess.check_output(["keytool","-exportcert","-alias","mrttracker","-keystore",str(ROOT/"signing/mrt-tracker.jks"),"-storepass","mrttracker"])
    expected=hashlib.sha256(cert).hexdigest()
    if len(digests)!=1 or digests[0]!=expected:
        raise RuntimeError(f"APK signer mismatch: expected {expected}, observed {digests}; refusing release")
    info=subprocess.check_output([str(aapt),"dump","badging",apk],text=True).splitlines()[0]
    if ("name='sg.mrttracker.app'" not in info or f"versionCode='{os.environ['VC']}'" not in info or f"versionName='{os.environ['VN']}'" not in info):
        raise RuntimeError("Incorrect public package/version")

def map_check():
    assets=PROJECT/"app/src/main/assets"
    try:
        data={n:json.loads((assets/(n+".json")).read_text(encoding="utf-8")) for n in ("buildings","tracks","exits")}
        return all(isinstance(x,(dict,list)) and bool(x) for x in data.values()) and bool(data["tracks"].get("ura"))
    except (OSError,ValueError,AttributeError): return False

if __name__=="__main__":
    action=sys.argv[1]
    if action=="select": select()
    elif action=="pack": pack()
    elif action=="handoff": handoff()
    elif action=="compile": compile_pc()
    elif action=="verify": verify(sys.argv[2])
    elif action=="map-check": sys.exit(0 if map_check() else 1)
    else: raise SystemExit("Unknown public hybrid action")
