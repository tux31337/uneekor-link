"""Run the PC and remote launch paths down to a fake Win32 call in an isolated Debug copy."""
import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from xml.etree import ElementTree

TARGET = Path(__file__).resolve().parents[2] / "target"


def substitute(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"Review the launch fixture for {old}")
    return source.replace(old, new)


def instrument(source):
    # Start with a ready WebSocket and monitor. Keep reservation, routing and launch policy.
    begin = source.index("var modelId =", source.index("var webSocketListening ="))
    end = source.index("stop.ThrowIfCancellationRequested();", begin)
    source = source[:begin] + """
            var modelName = Device.Define.LaunchMonitorModel.EYE_MINI_CORE;
            var serialNumber = "fixture";
            var version = "fixture";
            bool? reachable = true;
            """ + source[end:]
    for old, new in [
        ("await Task.Run(() => Interface.AppServer.Server.IsWebSocketListening())", "true"),
        ("Device.LaunchMonitor.Util.LibraryInstallDir(modelName)", "_ = modelName"),
        ("UneekorLauncher.Software.Util.InstallPath(resolvedSoftwareModel, true)", "AppContext.BaseDirectory"),
        ("UneekorLauncher.Software.Util.Kill(softwareModel)", "StartProbe.Cleanups++"),
        ("await PrepareStartupArguments(mainViewModel, softwareModel, options)", "await StartProbe.Arguments(options)"),
        ("Common.Display.Util.BackupDisplaySettings(Application.Current.Dispatcher)", "StartProbe.Backups++"),
        ("Process.Start(startInfo)", "StartProbe.Fallback()"),
        ('mainViewModel.SetWindow("minimizetotaskbar")', "StartProbe.Minimizes++"),
    ]:
        source = substitute(source, old, new)
    begin = source.index("await SoftwareStartReportTask(softwareModel, modelName.ToString()")
    watch = "mainViewModel.checkRunningAppScheduler.StartCheckRunningApp();"
    end = source.index(watch, begin) + len(watch)
    return source[:begin] + "StartProbe.Watches++;" + source[end:]


def instrument_process(source):
    # Keep the permission check and retry loop. Skip OS handles, telemetry and window polling.
    source = substitute(source, "(var r, id) = GetExplorerProcessId();", "(var r, id) = StartProbe.Explorer();")
    begin = source.index("result = CreateProcess(lpApplicationName,")
    end = source.index("if (result)", begin)
    source = source[:begin] + "result = StartProbe.Create(lpApplicationName, lpCommandLine);\n" + source[end:]
    begin = source.index("int errorCode = Marshal.GetLastWin32Error();", begin)
    end = source.index("catch (Exception ex)", source.index("Main window lookup failed", begin))
    return source[:begin] + """
                        await Task.Yield();
                    }
                }
                """ + source[end:]


def instrument_window(project):
    # Compile the request methods into a headless window with fake account, device and clock.
    wpf = project / "Link/Wpf"
    game = (wpf / "MainWindow.Game.cs").read_text(encoding="utf-8-sig")
    legacy = (wpf / "MainWindow.Legacy.cs").read_text(encoding="utf-8-sig")
    begin = legacy.index("    [DllImport(")
    end = legacy.index("    private async Task<WindowResult> StartGameForLinkAsync(")
    legacy = legacy[:begin] + legacy[end:]
    game = substitute(game, "JobScheduler.CheckRunningAppScheduler.RememberRunning(model);", "Remembered++;")
    game = substitute(game, "App.WindowUpdate?.IsVisible == true", "false")
    game = game.replace("Environment.TickCount64", "Now")
    game = game.replace("Software.Util.InstallPath(model, true)", "AppContext.BaseDirectory")
    game = game.replace("LinkGameWindow.Read(model, directory)", "Presence()")
    if "LinkGameWindow." in game or "Software.Util." in game:
        raise ValueError("Unexpected real game lookup in the headless window")
    for name, source in [("Game", game), ("Legacy", legacy)]:
        source = substitute(source, "public partial class MainWindow", "internal partial class StartWindowProbe")
        source = substitute(source, "Modules.Software.StartSoftware(_mainViewModel,", "Modules.Software.StartSoftware(null!,")
        (project / f"StartWindowProbe.{name}.cs").write_text(source, encoding="utf-8")


def instrument_manual_install(project):
    # Keep the real selection, scan and request guards. Never read the user's
    # chosen device or reach discovery, the distribution API or an installer.
    settings = project / "Models/SettingsModel.cs"
    text = settings.read_text(encoding="utf-8-sig")
    for kind, key, value in [("Int", "SelectedModel", "ModelId"), ("String", "SelectedSerialNumber", "Serial")]:
        text = substitute(text, f"get => Common.Registry.Read{kind}(Common.Registry.Key.Device.LaunchMonitor.{key});",
                          f"get => ManualInstallProbe.{value};")
    settings.write_text(text, encoding="utf-8")
    monitor = project / "Software/Availability/SelectedMonitor.cs"
    text = substitute(monitor.read_text(encoding="utf-8-sig"), "Views.MainWindow.ListenForMiniAsync(serial, stop)",
                      "Task.FromResult(ManualInstallProbe.Reachable)")
    monitor.write_text(text, encoding="utf-8")
    module = project / "WebViewModule/Module/Software.cs"
    text = substitute(module.read_text(encoding="utf-8-sig"), "await softwareApp.Refresh(false, requestedStage);",
                      "await ManualInstallProbe.Refresh();")
    text = substitute(text, "var result = SoftwareInstall(isUpdate, softwareDownload, softwareApp, postWebMessage, requestedStage);",
                      "var result = ManualInstallProbe.Accept();")
    module.write_text(text, encoding="utf-8")


def check_install_play(folder, product, *options):
    # Connect only the instrumented copy to the loopback Agent. No executable is selected by Node.
    catalog = product == "catalog"
    mode = ["--product-starts"] if catalog else ["--install-play", product, *options]
    with subprocess.Popen(["dotnet", "Build/Debug/UneekorLauncher.dll", *mode], cwd=folder,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as probe:
        try:
            flags = {"gameday": ["--gameday"], "view": ["--view"], "refine_plus": []}
            args = ["node", "scripts/game-install/verify-refine.mjs"]
            args.extend(["--products", "--product-starts"] if catalog else [*flags[product], "--install-play"])
            args.extend(options)
            subprocess.run(args,
                           cwd=TARGET.parent, stdin=probe.stdout, stdout=probe.stdin, check=True, timeout=400 if catalog else 90)
            probe.stdin.close()
            if probe.wait(timeout=5) != 0:
                raise RuntimeError(f"{product} install and play probe failed")
        finally:
            if probe.poll() is None:
                probe.kill()


def check(home, install_play=False, sync=False, products=False):
    stage = home.parents[1]
    if (stage.parent != TARGET or not re.fullmatch("pilot-[0-9a-f]{8}", stage.name)
            or home != stage / "Build/Debug" or not (home / "UneekorLauncher.dll").is_file()):
        raise ValueError("Expected a Build.ps1 Debug output under target")
    with tempfile.TemporaryDirectory(dir=TARGET, prefix="check-starts-") as folder:
        project = Path(folder) / "UneekorLauncher"
        shutil.copytree(stage / project.name, project, ignore=shutil.ignore_patterns("bin", "obj"))
        csproj = project / "UneekorLauncher.csproj"
        xml = ElementTree.parse(csproj)
        if any(xml.findall(".//" + tag) for tag in ("Exec", "ProjectReference", "PreBuildEvent", "PostBuildEvent")):
            raise ValueError("Unexpected launcher build events")
        xml.find(".//StartupObject").text = "StartProbe"
        xml.find(".//OutputType").text = "Exe"
        xml.write(csproj, encoding="utf-8")
        module = project / "WebViewModule/Module/Software.cs"
        module.write_text(instrument(module.read_text(encoding="utf-8-sig")), encoding="utf-8")
        util = project / "Common/Util.cs"
        util.write_text(instrument_process(util.read_text(encoding="utf-8-sig")), encoding="utf-8")
        instrument_window(project)
        instrument_manual_install(project)
        for name in ("StartProbe.cs", "StartWindowProbe.cs", "SessionProbe.cs", "ManualInstallProbe.cs"):
            shutil.copyfile(Path(__file__).with_name(name), project / name)
        subprocess.run(["dotnet", "build", csproj, "-c", "Debug", "-p:Platform=x64", "-p:NuGetAudit=false",
                        "-p:RunAnalyzers=false", "-p:DebugType=None", "-clp:ErrorsOnly"], check=True)
        subprocess.run(["dotnet", "Build/Debug/UneekorLauncher.dll"], cwd=folder, check=True, timeout=30)
        subprocess.run(["dotnet", "Build/Debug/UneekorLauncher.dll", "--session"], cwd=folder, check=True, timeout=30)
        if products:
            check_install_play(folder, "catalog", *(["--sync"] if sync else []))
        if install_play or (sync and not products):
            for product in ("gameday", "view", "refine_plus"):
                check_install_play(folder, product, *(["--sync"] if sync else []))
                check_install_play(folder, product, "--reconnect")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("home", type=Path, help="Isolated Build/Debug directory from Build.ps1")
    parser.add_argument("--install-play", action="store_true", help="Check mobile GameDay/VIEW setup and Refine+ update with launch on localhost")
    parser.add_argument("--products", action="store_true", help="Exercise all five isolated downloads and route v7 starts through the instrumented WPF")
    parser.add_argument("--sync", action="store_true", help="Also compare phone and launcher controls with headless Chromium")
    args = parser.parse_args()
    check(args.home.resolve(), args.install_play, args.sync, args.products)
