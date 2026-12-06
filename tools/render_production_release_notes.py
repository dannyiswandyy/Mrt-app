#!/usr/bin/env python3
"""Render the public release description from the actual signed APK's changelog."""
import json, re, sys, zipfile
from datetime import datetime
from pathlib import Path

folder=Path(sys.argv[1])
v=json.loads((folder/"version.json").read_text())
version=v["versionName"]
assert v["buildComplete"] is True and re.fullmatch(r"\d{4}\.\d{2}\.\d{2}-\d{4}",version)
with zipfile.ZipFile(folder/"mrt-tracker.apk") as z:
    js=z.read("assets/changelog.js").decode("utf-8")
data,_=json.JSONDecoder().raw_decode(js.split("window.MRT_CHANGELOG = ",1)[1])
embedded,_=json.JSONDecoder().raw_decode(js.split("window.MRT_APP_VERSION = ",1)[1])
assert embedded==version and data[0]["v"]==version and data[0]["items"]
date=datetime.strptime(version,"%Y.%m.%d-%H%M").strftime("%d %B %Y, %H:%M SGT")
lines=[f"**Updated: {date}**", "", f"## What's new in {version}", ""]
lines.extend("- "+x for x in data[0]["items"])
lines+=["","## Previous versions",""]
for e in data[1:]:
    label=e.get("v") or ("Earlier changes · "+e["date"] if e.get("day") else "Earlier changes")
    block=["",f"**{label}**",""]+["- "+x for x in e["items"]]
    if len("\n".join(lines+block))>110000:
        lines+=["","See Settings → What's new for the full version history."]
        break
    lines+=block
(folder/"public-release-notes.md").write_text("\n".join(lines)+"\n",encoding="utf-8")
print("Verified embedded version:",version,"; release history entries:",len(data))
