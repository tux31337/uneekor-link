"""Package clean, staged Link DEV builds locally. Never read a registered launcher's profile."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile


HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[1] / "target"


def stage(path, kind):
    resolved = Path(path).resolve(strict=True)
    if resolved.parent != TARGET.resolve() or not re.fullmatch("dev-" + kind + r"-[A-Za-z0-9]+", resolved.name):
        raise ValueError(f"Expected a fresh {kind} build under target")
    return resolved


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_apk(apk):
    sdk = Path(os.environ.get("ANDROID_HOME") or Path(os.environ["LOCALAPPDATA"]) / "Android/Sdk")
    tools = sdk / "build-tools/36.0.0"
    subprocess.run([tools / "apksigner.bat", "verify", apk], check=True)
    info = subprocess.check_output([tools / "aapt.exe", "dump", "badging", apk])
    for marker in (b"package: name='com.uneekor.app.linkdev'", b"application-label:'Link DEV'",
                   b"native-code: 'arm64-v8a' 'x86_64'"):
        if marker not in info:
            raise ValueError("Unexpected Android build")
    with ZipFile(apk) as archive:
        bundle = archive.read("assets/index.android.bundle")
        if b"/shared/027" in bundle or b"Seed trial practice" in bundle:
            raise ValueError("Trial code in DEV bundle")
        if not all(key in bundle for key in (b"/v1/chats/sync", b"/v1/report-requests", b"/v1/report-jobs", b"Link-Download-Queue", b"queue-all-install", b"install-install_wait",
                                             b"Link-Download-Details", b"install-update-files",
                                             b"install-cancel-hint", b"install-reuse", b"Link-Aimy-Setup",
                                             b"Link-Aimy-Update", b"aimy_setup_release", b"aimy_update_release")):
            raise ValueError("Missing the Link DEV download UI")


def launcher_files(build):
    folder = build / "launcher"
    if folder.resolve() != folder:
        raise ValueError("Unexpected launcher path")
    files = {}
    for item in sorted(folder.rglob("*")):
        if item.resolve() != item:
            raise ValueError("Link in staged launcher")
        if item.is_dir() or item.suffix.lower() == ".pdb":
            continue
        name = item.relative_to(folder).as_posix()
        if (any(part.startswith(".") for part in Path(name).parts)
                or item.suffix.lower() in {".key", ".pem", ".pfx", ".db", ".sqlite", ".dpapi", ".log", ".env", ".map"}
                or (item.suffix.lower() == ".json" and not name.endswith((".deps.json", ".runtimeconfig.json")))):
            raise ValueError(f"Unexpected file in staged launcher: {name}")
        files[name] = item
    for key in ("UneekorLauncher.exe", "UneekorLauncher.dll", "LinkAgent/UneekorLinkAgent.exe",
                "LinkAgent/UneekorLinkAgent.dll", "GameService/UneekorGameService.exe",
                "static/index.html", "static/home/index.html", "static/settings/link/index.html",
                "static/settings/software/index.html", "runtimes/win-x64/native/WebView2Loader.dll"):
        if key not in files:
            raise ValueError(f"Missing {key}")
    for subdir, component in (("service", "GameService/UneekorGameService.exe"), ("agent", "LinkAgent/UneekorLinkAgent.dll")):
        if digest(files[component]) != digest(build / subdir / files[component].name):
            raise ValueError(f"Mismatched {component}")
    markers = {b"stageFile", b"install_wait", b"pauseAll", b"jobAction", b"aimy-release-setup-0.1.22", b"aimy-release-update-0.1.22"}
    for name, item in files.items():
        if markers and name.endswith(".js"):
            code = item.read_bytes()
            markers = {key for key in markers if key not in code}
    if markers:
        raise ValueError("Missing the Link DEV launcher web UI")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("android_build")
    parser.add_argument("service_build")
    args = parser.parse_args()
    apk = stage(args.android_build, "apk") / "app/outputs/apk/release/uneekor-release.apk"
    verify_apk(apk)
    files = launcher_files(stage(args.service_build, "service"))
    dest = Path(tempfile.mkdtemp(prefix="dev-delivery-", dir=TARGET))
    android = dest / "Uneekor-Link-DEV.apk"
    windows = dest / "Uneekor-Launcher-DEV-x64.zip"
    guide = dest / "Link-DEV.txt"
    guide.write_text((HERE / guide.name).read_text(encoding="utf-8"), encoding="utf-8-sig")
    shutil.copyfile(apk, android)
    with ZipFile(windows, "x", compression=ZIP_DEFLATED, compresslevel=5) as archive:
        archive.write(guide, guide.name)
        for name, item in files.items():
            archive.write(item, "launcher/" + name)
    with ZipFile(windows) as archive:
        if archive.testzip() or len(archive.namelist()) != len(files) + 1:
            raise ValueError("ZIP verification failed")
    if digest(apk) != digest(android):
        raise ValueError("APK copy failed")
    (dest / "SHA256SUMS.txt").write_text("".join(f"{digest(p)}  {p.name}\n" for p in (android, windows, guide)), encoding="ascii")
    print(dest)


if __name__ == "__main__":
    main()
