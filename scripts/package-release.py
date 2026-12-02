"""Build an audited offline release ZIP from a checked Chrome build (Python 3 stdlib)."""
import argparse
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile


def sha(data):
    return hashlib.sha256(data).hexdigest()


def package(build, guide, output):
    build, guide, output = Path(build), Path(guide), Path(output)
    if output.exists():
        raise ValueError("Output already exists; choose a new directory")
    entries = {}
    for path in sorted(build.rglob("*")):
        if path.is_symlink():
            raise ValueError("Symlinks cannot be distributed")
        if path.is_dir():
            continue
        name = path.relative_to(build).as_posix()
        if name.endswith(".map"):
            continue  # Build maps remain available to check-artifact, never to users.
        allowed = name in {
            "manifest.json", "background.js", "fallback.html", "options.html",
            "portraits.html",
            "content-scripts/content.js", "content-scripts/extractor.js",
        } or re.fullmatch(
            r"(?:_locales/(?:en|zh_CN)/messages\.json|chunks/[^/]+\.js|assets/[^/]+\.css|icons/[^/]+\.(?:png|svg))", name
        )
        if not allowed:
            raise ValueError("Unexpected build file: " + name)
        data = path.read_bytes()
        if path.suffix == ".js":
            data = re.sub(rb"(?m)^\s*//[#@]\s*sourceMappingURL=[^\r\n]*", b"", data)
        elif path.suffix == ".css":
            data = re.sub(rb"/\*[#@]\s*sourceMappingURL=[^*]*\*/", b"", data)
        entries["MarkPerch/extension/" + name] = data
    runtime_count = len(entries)
    project = guide.parent.parent
    for name in ["LICENSE", "THIRD_PARTY_NOTICES.md", "PRIVACY.md", "PRIVACY.en.md", "SECURITY.md"]:
        path = project / name
        if not path.is_file() or path.is_symlink():
            raise ValueError("Missing or unsafe distribution document: " + name)
        entries["MarkPerch/" + name] = path.read_bytes()
    license_dir = project / "licenses"
    if license_dir.is_symlink():
        raise ValueError("Symlinked license directory")
    license_files = sorted(license_dir.glob("*.txt"))
    if not license_files:
        raise ValueError("Missing third-party license texts")
    for path in license_files:
        if path.is_symlink() or not path.is_file():
            raise ValueError("Unsafe license file")
        entries["MarkPerch/licenses/" + path.name] = path.read_bytes()
    english_guide = project / "docs/install-guide.en.md"
    if not english_guide.is_file() or english_guide.is_symlink():
        raise ValueError("Missing or unsafe English installation guide")
    if not guide.is_file() or guide.is_symlink():
        raise ValueError("Missing or unsafe installation guide")
    entries["MarkPerch/INSTALL.en.md"] = english_guide.read_bytes()
    entries["MarkPerch/安装使用.md"] = guide.read_bytes()
    manifest = json.loads(entries["MarkPerch/extension/manifest.json"])
    if not re.fullmatch(r"\d+(?:\.\d+){1,3}", manifest["version"]):
        raise ValueError("Invalid version")
    for name, data in entries.items():
        if name.endswith((".js", ".css", ".html", ".json", ".svg", ".md", ".txt")):
            if re.search(rb"(?:/Users/|/home/|[A-Za-z]:[\\/]Users[\\/])", data):
                raise ValueError("Personal filesystem path in " + name)
            if re.search(rb"(?:sk-[A-Za-z0-9_-]{24,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)", data):
                raise ValueError("Credential-like literal in " + name)
            if b"sourceMappingURL=" in data:
                raise ValueError("Debug map reference in " + name)
    output.mkdir(parents=True)
    archive = output / ("MarkPerch-" + manifest["version"] + "-" + date.today().strftime("%Y%m%d") + ".zip")
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zipped:
        for name, data in entries.items():
            zipped.writestr(name, data)
    with zipfile.ZipFile(archive) as zipped:
        if zipped.testzip() is not None:
            raise ValueError("Generated ZIP failed integrity check")
        if set(zipped.namelist()) != set(entries):
            raise ValueError("Generated ZIP entries do not match expected file set")
        if not all(zipped.read(name) == data for name, data in entries.items()):
            raise ValueError("Generated ZIP contents failed byte-for-byte verification")
    for name, data in entries.items():
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    receipt = {
        "version": manifest["version"], "bundle": archive.name,
        "bundle_bytes": archive.stat().st_size,
        "bundle_sha256": sha(archive.read_bytes()),
        "program_files": runtime_count,
        "files": {name: sha(data) for name, data in entries.items()},
        "source_maps": False, "personal_runtime_data": False,
        "runtime_transform": "Remove sourceMappingURL comments only",
    }
    (output / "manifest.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return receipt


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, default=root / ".output/chrome-mv3")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    subprocess.run(["node", str(root / "scripts/check-artifact.mjs"), str(args.build)], check=True)
    subprocess.run(["node", str(root / "scripts/check-licenses.mjs"), str(args.build)], check=True)
    version = json.loads((args.build / "manifest.json").read_text())["version"]
    output = args.output or root / "releases" / (version + "-release-" + date.today().strftime("%Y%m%d"))
    result = package(args.build, root / "docs/install-guide.md", output)
    print(json.dumps({k: v for k, v in result.items() if k != "files"}, indent=2))
