"""Compare the WPF source snapshot with the Agent's local pipe contract before pairing builds."""
import argparse
import json
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[2]
SHARED = ROOT / "windows/Shared"

# Only the Agent checks whether its settings listener is ready (023).
# Exclude this exact helper when comparing older WPF copies, never the wire or peer checks.
AGENT_PROBE = r'''    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool WaitNamedPipe(string name, uint timeout);

    // A health probe must not impersonate WPF or consume the settings connection.
    internal static bool SettingsReady() => WaitNamedPipe(@"\\.\pipe\" + Prefix + ".settings", 250);

'''


def read(path):
    return path.read_text(encoding="utf-8-sig").strip()


def service_sources(launcher):
    # The 025 project replaces specific stock sources in GameService.props. Ask
    # MSBuild for the evaluated Compile list without running any build targets.
    project = launcher.parent / "UneekorLauncher.csproj"
    data = json.loads(subprocess.check_output([
        "dotnet", "msbuild", str(project), "-nologo", "-p:GameServiceDemo=true",
        "-p:Configuration=Release", "-p:Platform=x64", "-getItem:Compile", "-getProperty:DefineConstants",
    ]))
    if "LINK_GAME_SERVICE" not in data["Properties"]["DefineConstants"].split(";"):
        raise ValueError("The launcher has not imported the 025 project")
    files = [Path(item["FullPath"]).resolve() for item in data["Items"]["Compile"]]
    expected = [SHARED / "AgentPipe.cs", launcher / "WindowsSession.cs",
                launcher / "Wpf/RemoteManagement.cs", launcher / "GameUpdates/ManagementLease.cs",
                ROOT / "windows/GameService/Client/GameAgent.cs",
                ROOT / "windows/GameService/Client/RetainedPackage.cs"]
    expected.extend(ROOT / "windows/GameUpdateTrial" / (name + ".cs") for name in
                    ("GameDayDownload", "GameDayJournal", "PackageDownload", "GameDayRefine", "GameDayRefineClient",
                     "GameDayRefinePackage", "GameDayRefineTask"))
    for path in expected:
        if not path.is_file() or [f for f in files if f.name == path.name] != [path.resolve()]:
            raise ValueError(f"Unexpected 025 source for {path.name}")
    return {f.name: f for f in expected}


def check(launcher, legacy=False, service=False):
    overrides = service_sources(launcher) if service else {}
    # LinkAction travels as an integer. Reordering members breaks installed peers.
    for name in ("AgentPipe.cs", "WindowsSession.cs"):
        source, peer = read(SHARED / name), read(overrides.get(name, launcher / name))
        if name == "AgentPipe.cs" and AGENT_PROBE not in peer:
            source = source.replace(AGENT_PROBE, "", 1)
        if legacy and name == "AgentPipe.cs":
            source = source.replace(""",
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    JsonElement? Download = null""", "", 1)
        if source != peer:
            raise ValueError(f"Review the launcher snapshot of {name}")
    client = read(launcher / "LinkClient.cs")
    journal = read(launcher / "Journal.cs")
    actions = client[client.index("internal enum LinkAction"):client.index("internal sealed record LauncherControl")]
    messages = journal[journal.index("internal sealed record SoftwareProduct"):journal.index("// One directory")]
    local = read(SHARED / "Messages.cs")
    if legacy:
        local = local.replace("AimyStart, GameDownload }", "AimyStart }", 1).replace(""",
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] System.Text.Json.JsonElement? download = null""", "", 1)
    if local[local.index("internal enum LinkAction"):] != (actions + messages).strip():
        raise ValueError("Review the action order, product mapping and request/result serialization")
    if not legacy:
        retained = overrides.get("RetainedPackage.cs", launcher / "GameUpdates/RetainedPackage.cs")
        if read(ROOT / "windows/GameService/Client/RetainedPackage.cs") != read(retained):
            raise ValueError("Review the launcher copy of RetainedPackage")
        for name in ("GameUpdateCoordinator", "GameUpdateJob", "PackageDownload",
                     "DownloadCheckpoint", "StagingPlan", "InstallSafety", "GameDayDownload", "GameDayJournal",
                     "GameDayInstallation", "GameDayReview", "GameDayReviewClient",
                     "GameDayRefine", "GameDayRefineClient", "GameDayRefinePackage", "GameDayRefineTask"):
            file = name + ".cs"
            if read(ROOT / "windows/GameUpdateTrial" / file) != read(overrides.get(file, launcher / "GameUpdates" / file)):
                raise ValueError(f"Review the launcher copy of {name}")
        updates = launcher.parent / "Software/Updates"
        shared = [ROOT / "windows/GameInstaller" / name for name in
                  ("GameDayPayload.cs", "ReleaseReview.cs", "GameDay20261109.json")]
        shared.extend(sorted((ROOT / "windows/LauncherUpdate").glob("*.cs")))
        for source in shared:
            if read(source) != read(updates / source.name):
                raise ValueError(f"Review the launcher update copy of {source.name}")
        print("PASS launcher update engine, package decoder and inventory")
    print("PASS shared pipe, Windows session checks, actions and request/result types")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("launcher", nargs="?", type=Path, default=ROOT.parent / "uneekor-launcher/UneekorLauncher/Link")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--legacy", action="store_true")
    mode.add_argument("--game-service", action="store_true")
    args = parser.parse_args()
    check(args.launcher, legacy=args.legacy, service=args.game_service)
