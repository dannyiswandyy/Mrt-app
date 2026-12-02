"""Package the approved public web runtime into Android; verify website parity.
Only files already approved in web/ are used, never a private checkout.
"""
from argparse import ArgumentParser
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from shutil import copy2
from urllib.parse import urlsplit, unquote

ROOT_TYPES = {".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".wasm",
              ".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2", ".ttf"}
ASSET_DIRS = {"fonts", "icons", "assets", "models", "images", "audio", "sounds"}
GENERATED = {"changelog.js"}
REQUIRED = {"index.html", "config.js"}

class References(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = set()
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        ref = attrs.get("src") if tag == "script" else attrs.get("href") if tag == "link" else None
        if not ref:
            return
        url = urlsplit(ref)
        if url.scheme or url.netloc or not url.path:
            return
        path = PurePosixPath(unquote(url.path))
        if path.is_absolute() or ".." in path.parts:
            raise ValueError("Nonportable public asset reference: " + ref)
        self.paths.add(path.as_posix())

def inventory(web):
    result = {}
    for path in sorted(web.rglob("*")):
        rel = path.relative_to(web)
        if path.is_symlink():
            raise ValueError("Symlink in public tree: " + str(rel))
        if not path.is_file() or any(x.startswith(".") for x in rel.parts):
            continue
        if len(rel.parts) == 1 and path.suffix.lower() in ROOT_TYPES or len(rel.parts) > 1 and rel.parts[0] in ASSET_DIRS:
            result[rel.as_posix()] = path
    missing = REQUIRED - result.keys()
    if missing:
        raise ValueError("Missing required public files: " + ", ".join(sorted(missing)))
    refs = References()
    refs.feed(result["index.html"].read_text(encoding="utf-8"))
    missing = refs.paths - result.keys() - GENERATED
    if missing:
        raise ValueError("Missing public runtime references: " + ", ".join(sorted(missing)))
    return result

def verify(web, target):
    files = inventory(web)
    for name, source in files.items():
        dest = target / name
        if not dest.is_file() or sha256(source.read_bytes()).digest() != sha256(dest.read_bytes()).digest():
            raise ValueError("Public runtime parity failure: " + name)
    return len(files)

def pack(web, target):
    for name, source in inventory(web).items():
        dest = target / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        copy2(source, dest)
    return verify(web, target)

def main():
    p = ArgumentParser()
    p.add_argument("action", choices=["check", "pack", "verify"])
    p.add_argument("--web", type=Path, default=Path("web"))
    p.add_argument("--target", type=Path)
    args = p.parse_args()
    if args.action == "check":
        count = len(inventory(args.web))
    else:
        if args.target is None:
            p.error("--target required")
        count = (pack if args.action == "pack" else verify)(args.web, args.target)
    print(f"Public runtime {args.action}: {count} files")

if __name__ == "__main__":
    main()
