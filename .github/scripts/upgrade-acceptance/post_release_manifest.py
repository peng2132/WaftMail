"""After publication: read the public stable manifest exactly as 0.4.8 does and check it.

Signatures are checked with the release key 0.4.8 was built with (the repository's
WAFT_UPDATER_PUBLIC_KEY), against the bytes the public URLs serve. Then the unmodified 0.4.8 updater hook is run against that manifest.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
REPO = "peng2132/WaftMail"
ENDPOINT = f"https://github.com/{REPO}/releases/latest/download/latest.json"
NAMES = {
    "darwin-aarch64": "Waft.app.tar.gz",
    "darwin-x86_64": "Waft_x64.app.tar.gz",
    "windows-x86_64": "Waft_{v}_x64-setup.exe",
}


def require(value, code):
    if not value:
        print(f"proof post_release_manifest={code}", flush=True)
        sys.exit(1)
    return value


def get(url, limit):
    request = urllib.request.Request(url, headers={"User-Agent": "waft-post-release-check"})
    with urllib.request.urlopen(request, timeout=120) as reply:
        require(reply.status == 200, "http_status")
        data = reply.read(limit + 1)
    require(len(data) <= limit, "too_large")
    return data


def main():
    request = json.loads(Path(".github/post-release.json").read_text("utf-8"))
    expected = request["expected"]
    require(isinstance(expected, str) and expected.count(".") == 2
            and all(p.isdigit() for p in expected.split(".")), "request")
    conf = json.loads(subprocess.check_output(
        ["git", "show", "v0.4.8:src-tauri/tauri.conf.json"], text=True))
    updater = conf["plugins"]["updater"]
    require(updater["endpoints"] == [ENDPOINT], "released_endpoint")
    manifest = json.loads(get(ENDPOINT, 1 << 20))
    print(f"public latest.json version={manifest.get('version')}", flush=True)
    require(manifest.get("version") == expected, "unexpected_public_version")
    mode = "negative" if expected == "0.4.8" else "positive"
    if mode == "positive":
        require(sorted(manifest["platforms"]) == sorted(NAMES), "platforms")
        sums = get(f"https://github.com/{REPO}/releases/download/v{expected}/SHA256SUMS.txt", 1 << 16)
        listed = {}
        for row in sums.decode("ascii").splitlines():
            parts = row.split()
            if len(parts) == 2:
                listed[parts[1].lstrip("*")] = parts[0]
        verify = runpy.run_path(str(HERE.parent / "verify-gpui-candidate.py"))["verify_signature"]
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            key = folder / "updater.pub"
            key.write_bytes(base64.b64decode(os.environ["WAFT_UPDATER_PUBLIC_KEY"].strip(), validate=True))
            for target, pattern in NAMES.items():
                name = pattern.format(v=expected)
                item = manifest["platforms"][target]
                require(item["url"] == f"https://github.com/{REPO}/releases/download/v{expected}/{name}",
                        "url_" + target)
                asset = folder / name
                asset.write_bytes(get(item["url"], 1 << 30))
                (folder / (name + ".sig")).write_text(item["signature"], "ascii")
                verify(asset, expected, key)
                require(listed.get(name) == hashlib.sha256(asset.read_bytes()).hexdigest(), "sum_" + target)
                print(f"proof post_release_manifest=signed target={target} key=0.4.8", flush=True)
            path = folder / "latest.json"
            path.write_text(json.dumps(manifest), "utf-8")
            subprocess.run(["node", str(HERE / "old_update_contract.mjs"), str(path), expected], check=True)
            print("proof post_release_manifest=old_hook_accepts", flush=True)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        print(f"expected={expected}", file=out)
        print(f"mode={mode}", file=out)


if __name__ == "__main__":
    main()
