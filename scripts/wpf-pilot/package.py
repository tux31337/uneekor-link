"""Bundle the standalone frontend launcher from an isolated, sanitized x64 Debug build."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from frontend import NATIVE, TARGET, sanitized

NAME = "uneekor-link-launcher-frontend-win-x64-v4.zip"
SHARED_NAME = "uneekor-link-shared-pc-win-x64.zip"
PROGRAMS = ("UneekorLauncher", "UneekorLauncherSettings", "UneekorLaunchMonitor")
NATIVE_FILES = """
avcodec-60.dll avdevice-60.dll avfilter-9.dll avformat-60.dll avutil-58.dll swresample-4.dll
swscale-7.dll BugSplat64.dll BugSplatRc64.dll BsSndRpt64.exe Calibration.dll EYEXOAdapt64.dll
EYEXRAdapt64.dll libcurl-d.dll libcurl.dll live555.dll Nori_Xvision_API_x64.dll OpenCvSharpExtern.dll SwingOptix.dll
vcruntime140.dll vcruntime140_1.dll XPAdapt64.dll XSAdapt64.dll z3camAdapt64.dll
zlib1.dll zlibd1.dll REFINE+.ico REFINE.ico Third-partyConnector.ico ThirdpartyConnector.ico
""".split()


def shared_files():
    scripts = TARGET.parent / "scripts"
    shared = scripts / "shared-pc"
    caddy = TARGET / "caddy-2.11.9"
    if hashlib.sha256((caddy / "caddy.exe").read_bytes()).hexdigest() != (
        "2622e239c79df700b0eb92cbd950d1edee365e155a7859f358f0e55f002df591"
    ):
        raise ValueError("Review the Caddy 2.11.9 Windows x64 binary")
    files = {
        "README.md": shared / "README.md", "Setup.ps1": shared / "Setup.ps1",
        "server/caddy.exe": caddy / "caddy.exe", "server/LICENSE": caddy / "LICENSE",
        "server/link-server.exe": TARGET / "shared-pc-kit/server-build/release/link-server.exe",
        "agent/Set-LinkAgent.ps1": TARGET.parent / "windows/Set-LinkAgent.ps1",
    }
    for name in ("shared-pc/Caddyfile", "shared-pc/server.mjs", "launcher-api.mjs",
                 "local-tls.mjs", "processes.mjs", "phone/usb.mjs"):
        files["scripts/" + name] = scripts / name
    for name in ("Serilog.dll", "UneekorLinkAgent.exe", "UneekorLinkAgent.dll",
                 "UneekorLinkAgent.deps.json", "UneekorLinkAgent.runtimeconfig.json"):
        files["agent/" + name] = TARGET / "shared-pc-kit/agent" / name
    return files


def windows_files(build, shared_pc=False):
    if build.parent.name != "Build" or build.name != "Debug" or build.parents[2] != TARGET:
        raise ValueError("Expected isolated target/<stage>/Build/Debug")
    required = set(NATIVE_FILES)
    if not shared_pc:
        required.add("Start-Pilot.ps1")
    required.update(("UneekorLauncher.dll.config",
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

    files = shared_files() if shared_pc else {"README.md": Path(__file__).with_name("frontend.md")}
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
    if not shared_pc and files["launcher/Start-Pilot.ps1"].read_bytes() != Path(__file__).with_name("Start-Pilot.ps1").read_bytes():
        raise ValueError("Stale startup script")

    _, excluded = sanitized(NATIVE)
    for entry, path in files.items():
        data = path.read_bytes()
        if any(value in data for value in excluded):
            raise ValueError(f"Embedded credential in {entry}")
        if entry in ("server/link-server.exe", "agent/UneekorLinkAgent.dll") and any(
            str(folder).encode(codec) in data for codec in ("utf-8", "utf-16le")
            for folder in (Path.home(), TARGET.parent, NATIVE.parent)
        ):
            raise ValueError(f"Embedded local build path in {entry}")
    for program in PROGRAMS:
        binary = files[f"launcher/{program}.dll"].read_bytes()
        if any(
            str(folder).encode(codec) in binary for codec in ("utf-8", "utf-16le")
            for folder in (Path.home(), TARGET.parent, NATIVE.parent)
        ):
            raise ValueError(f"Embedded local build path in {program}")
        if program == "UneekorLauncher":
            markers = ("uneekor-launcher-web", "UNEEKOR_LINK_AGENT_CONFIG") if shared_pc else (
                "NEXT_PUBLIC_API_KEY", "UNEEKOR_LINK_PILOT_SESSION")
            if not all(key.encode("utf-16le") in binary for key in markers) or (b"SharedPcTest" in binary) != shared_pc:
                raise ValueError("Build the matching -SharedPc or -Frontend launcher first")
    return files


def bundle(files, name=NAME):
    archive = TARGET / name
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=5) as output:
        for entry, path in sorted(files.items()):
            output.write(path, entry)
    with zipfile.ZipFile(archive) as output:
        if output.testzip() or sorted(output.namelist()) != sorted(files):
            raise ValueError("Archive verification failed")
    with archive.open("rb") as stream:
        print(archive.name, len(files), hashlib.file_digest(stream, "sha256").hexdigest())


if __name__ == "__main__":
    shared = sys.argv[2:] == ["--shared-pc"]
    if not shared and len(sys.argv) != 2:
        raise SystemExit("package.py <isolated Debug directory> [--shared-pc]")
    bundle(windows_files(Path(sys.argv[1]).resolve(), shared), SHARED_NAME if shared else NAME)
