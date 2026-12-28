"""Build a one-folder WPF overlay from a native handoff and a signed DEV build."""
import argparse
import hashlib
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[2]
SERVICE = ROOT / "windows/GameService"
CLIENT = SERVICE / "Client"
MANAGED = CLIENT / "Managed"
UPDATES = ROOT / "windows/GameUpdateTrial"


def replace(value, before, after):
    if value.count(before) != 1:
        raise ValueError("Native source changed, review integration point " + before[:48])
    return value.replace(before, after)


def project(value):
    start = value.index("<!-- Only the local Debug solution opts into the adjacent Link service client.")
    end = value.index("<ItemGroup", start)
    value = value[:start] + '<Import Project="Link\\Managed\\Launcher.props" />\n\t' + value[end:]
    start = value.index('\t<Import Project="..\\..\\uneekor-link\\windows\\GameService\\Client\\GameService.props"')
    value = value[:start] + value[value.index("</Project>", start):]
    if "uneekor-link\\" in value or value.count("'$(LinkGameDebug)' != 'true'") < 2:
        raise ValueError("Check native build events and imports")
    return value


def registration(value):
    value = replace(value, "base.OnContentRendered(e);\n        try\n        {",
                    "base.OnContentRendered(e);\n        try\n        {\n            if (!InstalledGameService.Available()) return;")
    value = replace(value, 'Path.Combine(AppContext.BaseDirectory, "GameService", GameService.FileName)',
                    "InstalledGameService.Prepare()")
    start = value.index("    // Pairing and normal PC control")
    if "private async Task StartGameAgent()" not in value[start:] or not value.rstrip().endswith("}\n#endif"):
        raise ValueError("Check the companion Agent startup")
    return value[:start].rstrip() + "\n}\n#endif\n"


def overlay(native, game, output):
    image = (game / "service/UneekorGameService.exe").read_bytes()
    digest = hashlib.sha256(image).hexdigest().upper()
    pin = game / "GameServicePin.g.cs"
    if f'const string Sha256 = "{digest}"' not in pin.read_text(encoding="utf-8-sig"):
        raise ValueError("Service build and pin differ")
    # The only input from the native repository is its reviewed source diff.
    files = {p.relative_to(native).as_posix(): p.read_bytes() for p in native.rglob("*") if p.is_file()}
    if any(Path(p).suffix.lower() not in (".cs", ".csproj", ".xaml")
           and p != "Software/Updates/GameDay20261109.json" for p in files):
        raise ValueError("Unexpected file in the launcher overlay")

    def edit(path, apply):
        text = files[path].decode("utf-8")
        newline = "\r\n" if "\r\n" in text else "\n"
        files[path] = apply(text.replace("\r\n", "\n")).replace("\n", newline).encode("utf-8")

    edit("UneekorLauncher.csproj", project)
    edit("Views/MainWindow.GameService.cs", registration)
    edit("Views/MainWindow.Link.cs", lambda s: replace(s, "#if LINK_GAME_SERVICE\n        _ = StartGameAgent();\n#endif\n", ""))
    edit("Link/Wpf/LinkCommandHandler.cs", lambda s: replace(s, "GameAgent.Downloads", "InstalledGameService.Downloads"))
    sources = [
        MANAGED / "Launcher.props", MANAGED / "InstalledGameService.cs",
        ROOT / "windows/Shared/AgentPipe.cs", ROOT / "windows/LinkDemo/DemoStorage.cs",
        ROOT / "scripts/wpf-pilot/registration/RegistrationFlow.cs", SERVICE / "refine-space.json",
        *[SERVICE / (name + ".cs") for name in ("AimyPackage", "GameService", "InstallClaims", "GameDayPackage", "RefineSetupPackage")],
        CLIENT / "RefineSetupParts.cs", CLIENT / "RetainedPackage.cs",
        *[UPDATES / (name + ".cs") for name in ("GameDayJournal", "PackageDownload", "GameDayRefineTask",
            "GameDayRefinePackage", "GameDayRefineClient", "GameDayRefine", "GameDayQueue", "GameDayDownload")],
        pin,
    ]
    for source in sources:
        key = "Link/Managed/" + source.name
        if key in files:
            raise ValueError("Duplicate source " + key)
        files[key] = source.read_bytes()
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as archive:
        for name, data in sorted(files.items()):
            archive.writestr("UneekorLauncher/" + name, data)
    print(output.name, len(files), "files, service SHA-256", digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native", type=Path, help="UneekorLauncher folder of the source-only diff")
    parser.add_argument("game", type=Path, help="game folder from publish-agent.ps1 -IncludeGameService")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    overlay(args.native, args.game, args.output)
