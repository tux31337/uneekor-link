; Packing check only. Never run the launcher or install the test payload.
[Setup]
AppId=UneekorLink025BundleTrial
AppName=Link 025 {#Mode} bundle test
AppVersion=1
OutputBaseFilename=VerifyLauncher{#Mode}Bundle
OutputDir=.
PrivilegesRequired=lowest
Uninstallable=no
CreateAppDir=no
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
CloseApplications=no
RestartApplications=no
Compression=zip
SolidCompression=no

[Files]
Source: "UneekorLauncher.exe"; Flags: dontcopy
Source: "UneekorLauncher.dll"; Flags: dontcopy
Source: "UneekorGameUpdater.exe"; Flags: dontcopy

[Code]
procedure VerifyFile(const Name, Expected: String);
begin
  ExtractTemporaryFile(Name);
  if CompareText(GetSHA256OfFile(ExpandConstant('{tmp}\') + Name), Expected) <> 0 then
    RaiseException('Payload hash mismatch ' + Name);
  Log('PASS SHA256 ' + Name + ' ' + Expected);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ExitCode: Integer;
begin
  if CurStep <> ssInstall then Exit;
  VerifyFile('UneekorLauncher.exe', '{#LauncherHash}');
  VerifyFile('UneekorLauncher.dll', '{#LibraryHash}');
  VerifyFile('UneekorGameUpdater.exe', '{#HelperHash}');
  if not Exec(ExpandConstant('{tmp}\UneekorGameUpdater.exe'), '--self-check', ExpandConstant('{tmp}'),
              SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
    RaiseException('Non-elevated updater self-check failed');
  Log('PASS {#Mode} non-elevated updater self-check');
end;
