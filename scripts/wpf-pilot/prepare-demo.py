"""Touch only the isolated WPF copy used by the internal 025 installer."""
from pathlib import Path
from shutil import copyfile
import sys

import frontend

stage = Path(sys.argv[1]).resolve()
frontend.prepare(stage)
source = stage / "UneekorLauncher"
windows = frontend.TARGET.parent / "windows"
link = source / "Link"


def replace(name, before, after):
    path = source / name
    text = path.read_text(encoding="utf-8-sig")
    if text.count(before) != 1:
        raise ValueError(f"Review demo integration in {name}")
    path.write_text(text.replace(before, after), encoding="utf-8-sig")


# Retain the first-party launch monitor client used for actual device checks.
# Keep test logins, embedded server certificates and telemetry out of the kit.
for name in ("WebViewModule/Module/AppInterfaceClient.cs", "Interface/AppClient/Client.cs"):
    copyfile(frontend.NATIVE / name, source / name)
replace("Network/WebApiNew.cs", '(System.Environment.GetEnvironmentVariable("NEXT_PUBLIC_API_KEY") ?? "")',
        'System.IO.File.ReadAllText(System.IO.Path.Combine(System.AppContext.BaseDirectory, "web-key.txt"))')
replace("App.xaml.cs", "SetAppUserModelId(App.AppUserModelID);", """
            try
            {
                Link.ViewSetupConsent.StartAgent();
            }
            catch (Exception)
            {
                System.Windows.MessageBox.Show("시연용 Link Agent를 시작하지 못했습니다. 설치한 Windows 계정에서 일반 권한으로 실행하고 중복 실행을 확인하세요.", "Uneekor Link Demo");
                Shutdown(2);
                return;
            }
            SetAppUserModelId(App.AppUserModelID);""")
# Do not let the normal launcher or web auto-update replace a pinned build.
replace("App.xaml.cs", """WindowUpdate = new Views.UpdateWindow();
            WindowUpdate.Show();

            await WindowUpdate.CheckAll();""", "WindowMainShow();")
replace("ViewModels/MainWebViewModel.cs",
        "private string webViewCachePath = UneekorLauncher.Device.LaunchMonitor.Util.LibraryAppCacheDir();",
        'private string webViewCachePath = System.IO.Path.Combine(Link.DemoLayout.Profile, "WebView");')
replace("Link/Wpf/LinkCommandHandler.cs",
        'Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),\n'
        '                "Uneekor", "Link", "GameDay")', 'Path.Combine(DemoLayout.Profile, "Downloads")')
replace("Link/Wpf/LinkCommandHandler.cs",
        'var enabled = Environment.GetEnvironmentVariable("UNEEKOR_LINK_GAMEDAY_DOWNLOAD");\n'
        '        if ((enabled != "1" && !(enabled == null && ViewSetupConsent.Desktop)) ||',
        'if (!ViewSetupConsent.Desktop ||')
copyfile(windows / "Shared/AgentPipe.cs", link / "AgentPipe.cs")
copyfile(windows / "LinkDemo/DemoLayout.cs", link / "DemoLayout.cs")
copyfile(windows / "LinkDemo/DemoClient.cs", link / "ViewSetupConsent.cs")
copyfile(windows / "LinkDemo/DemoCache.cs", link / "GameUpdates/DemoCache.cs")
copyfile(windows / "GameService/Client/RetainedPackage.cs", link / "GameUpdates/RetainedPackage.cs")
for name in ("GameDayQueue.cs", "GameDayDownload.cs", "GameDayJournal.cs", "PackageDownload.cs", "GameDayRefine.cs", "GameDayRefineClient.cs",
             "GameDayRefineTask.cs", "GameDayRefinePackage.cs"):
    copyfile(windows / "GameUpdateTrial" / name, link / "GameUpdates" / name)
