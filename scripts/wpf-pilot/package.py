"""Bundle the standalone frontend launcher from an isolated, sanitized x64 Debug build."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from frontend import NATIVE, TARGET, sanitized

NAME = "uneekor-link-launcher-frontend-win-x64-v4.zip"
PROGRAMS = ("UneekorLauncher", "UneekorLauncherSettings", "UneekorLaunchMonitor")
NATIVE_FILES = """
avcodec-60.dll avdevice-60.dll avfilter-9.dll avformat-60.dll avutil-58.dll swresample-4.dll
swscale-7.dll BugSplat64.dll BugSplatRc64.dll BsSndRpt64.exe Calibration.dll EYEXOAdapt64.dll
EYEXRAdapt64.dll libcurl-d.dll libcurl.dll live555.dll Nori_Xvision_API_x64.dll OpenCvSharpExtern.dll SwingOptix.dll
vcruntime140.dll vcruntime140_1.dll XPAdapt64.dll XSAdapt64.dll z3camAdapt64.dll
zlib1.dll zlibd1.dll REFINE+.ico REFINE.ico Third-partyConnector.ico ThirdpartyConnector.ico
""".split()


def windows_files(build):
    if build.parent.name != "Build" or build.name != "Debug" or build.parents[2] != TARGET:
        raise ValueError("Expected isolated target/<stage>/Build/Debug")
    required = set(NATIVE_FILES)
    required.update(("Start-Pilot.ps1", "UneekorLauncher.dll.config",
                     "runtimes/win-x64/native/WebView2Loader.dll", "QRCoder.dll", "Microsoft.Web.WebView2.Wpf.dll"))
    for lang in ("de", "es", "fr", "ja", "ko", "zh"):
        required.add(f"{lang}/UneekorLauncher.resources.dll")
    for program in PROGRAMS:
        required.update(program + ext for ext in (".dll", ".exe", ".deps.json", ".runtimeconfig.json"))
        deps = json.loads((build / (program + ".deps.json")).read_text(encoding="utf-8-sig"))
        for target in deps["targets"].values():
            for lib in target.values():
                for kind in ("runtime", "native"):
                    required.update(Path(item).name for item in lib.get(kind, {}))
                required.update(item for item in lib.get("runtimeTargets", {})
                                if item.startswith(("runtimes/win/", "runtimes/win-x64/")))

    files = {"README.md": Path(__file__).with_name("frontend.md")}
    for path in build.rglob("*"):
        rel = path.relative_to(build)
        if path.is_symlink() or not path.resolve().is_relative_to(build):
            raise ValueError("Unexpected link in build directory")
        if rel.parts[0].lower() in {"static", "launcher-web", "node_modules", ".next", "out"}:
            raise ValueError("Unexpected web content")
        if path.is_dir() or path.suffix in {".pdb", ".xml"}:
            continue
        # This optional EYE MINI LITE driver embeds an account API key, even in signed builds.
        if rel.as_posix() == "Valkyrie_LM.dll":
            continue
        if rel.parts[0] == "runtimes" and rel.parts[1] not in {"win", "win-x64"}:
            continue
        name = rel.as_posix()
        if name not in required:
            raise ValueError(f"Review unexpected build file: {name}")
        required.remove(name)
        files["launcher/" + name] = path
    if required:
        raise ValueError(f"Missing files: {sorted(required)}")
    if files["launcher/Start-Pilot.ps1"].read_bytes() != Path(__file__).with_name("Start-Pilot.ps1").read_bytes():
        raise ValueError("Stale startup script")

    _, excluded = sanitized(NATIVE)
    for entry, path in files.items():
        data = path.read_bytes()
        if any(value in data for value in excluded):
            raise ValueError(f"Embedded credential in {entry}")
    for program in PROGRAMS:
        binary = files[f"launcher/{program}.dll"].read_bytes()
        if any(
            str(folder).encode(codec) in binary for codec in ("utf-8", "utf-16le")
            for folder in (Path.home(), TARGET.parent, NATIVE.parent)
        ):
            raise ValueError(f"Embedded local build path in {program}")
        if program == "UneekorLauncher" and not all(
            key.encode("utf-16le") in binary for key in ("NEXT_PUBLIC_API_KEY", "UNEEKOR_LINK_PILOT_SESSION")
        ):
            raise ValueError("Build with -Frontend first")
    return files


def bundle(files):
    archive = TARGET / NAME
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=5) as output:
        for entry, path in sorted(files.items()):
            output.write(path, entry)
    with zipfile.ZipFile(archive) as output:
        if output.testzip() or sorted(output.namelist()) != sorted(files):
            raise ValueError("Archive verification failed")
    with archive.open("rb") as stream:
        print(archive.name, len(files), hashlib.file_digest(stream, "sha256").hexdigest())


if __name__ == "__main__":
    bundle(windows_files(Path(sys.argv[1]).resolve()))
