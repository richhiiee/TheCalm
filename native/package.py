"""Assemble the store helper and the offline Windows folder. Only explicitly named files ship."""
import io
import json
from pathlib import Path, PurePosixPath
import zipfile

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
HELPER = DIST / "Windows helper"
FILES = (
    "Install.cmd", "Uninstall.cmd", "CalmSkipBridge.exe", "CalmSkipAirPlay.exe",
    "LICENSE", "COPYING.GPL", "Third-party notices.txt", "AirPlay source.zip",
)


def add(archive, name, data):
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name:
        raise ValueError("Unsafe archive path")
    item = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    item.external_attr = 0o100644 << 16
    archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def sender_source(data):
    # tar.exe records each build's extraction time, including for identical files.
    # Keep the complete source with stable paths, ordering and ZIP timestamps.
    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(result, "w") as dest:
        for entry in sorted(src.infolist(), key=lambda f: f.filename):
            if not entry.is_dir():
                name = PurePosixPath(entry.filename).as_posix()
                add(dest, name, src.read(entry))
        if not {"go.mod", "internal/airplay/tab_input.go", "cmd/doubletake/receivers.go"} <= set(dest.namelist()):
            raise RuntimeError("Missing modified sender source")
    return result.getvalue()


def package(store=False):
    with zipfile.ZipFile(DIST / "thecalm-skip.zip") as browser:
        version = json.loads(browser.read("manifest.json"))["version"]
        guide = (ROOT / "native" / "start.html").read_text(encoding="utf-8")
        skip = "<!--development-->" if store else "<!--store-->"
        guide = "\n".join(line for line in guide.splitlines() if not line.lstrip().startswith(skip))
        guide = guide.replace("<!--store-->", "").replace("<!--development-->", "")
        guide = guide.replace("{{VERSION}}", version)
        if store:
            guide = guide.replace('"extension/icons/', '"icons/')
        suffix = "-Helper" if store else ""
        output = DIST / f"CalmSkip-{version}-Windows{suffix}.zip"
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as bundle:
            add(bundle, "Start here.html", guide.encode("utf-8"))
            if store:
                for name in ("privacy.html", "icons/icon-32.png", "icons/icon-48.png"):
                    add(bundle, name, browser.read(name))
            else:
                for entry in browser.infolist():
                    add(bundle, "extension/" + entry.filename, browser.read(entry))
            for name in FILES:
                path = HELPER / ("Install-Store.cmd" if store and name == "Install.cmd" else name)
                if path.is_symlink() or not path.is_file():
                    raise RuntimeError("Run native/build.ps1 first. Missing build file " + name)
                data = path.read_bytes()
                if name.endswith(".exe") and data[:2] != b"MZ":
                    raise RuntimeError("Invalid executable " + name)
                if name == "AirPlay source.zip":
                    data = sender_source(data)
                add(bundle, "Windows helper/" + name, data)
    with zipfile.ZipFile(buffer) as archive:
        if archive.testzip() is not None:
            raise RuntimeError("Bundle integrity check failed")
    output.write_bytes(buffer.getvalue())
    print("Packaged", output)


if __name__ == "__main__":
    package()
    package(store=True)
