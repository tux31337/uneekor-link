; Compile-only host for the production include. Never output an installer.
[Setup]
AppName=Uneekor Link VIEW syntax check
AppVersion=1
DefaultDirName={tmp}\LinkViewSyntaxCheck
PrivilegesRequired=lowest
Output=no

#include "..\LauncherSetup\LinkView.iss"

[Icons]
Name: "{group}\Launcher"; Filename: "{code:LinkViewLauncherDir}\UneekorLauncher.exe"

[Code]
{ Check that the include coexists with the existing installer events. }
procedure CurStepChanged(Step: TSetupStep);
begin
end;

procedure DeinitializeSetup;
begin
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
end;
