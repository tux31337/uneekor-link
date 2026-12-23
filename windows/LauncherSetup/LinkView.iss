; Include in the signed, administrator-level launcher Setup or Update.
; Only the local wizard may opt in. Requests from Link never run this code.
#ifndef ViewDeploy
  #define ViewDeploy "Deploy"
#endif
#define ViewHome "{commonpf64}\Uneekor"
#define ViewOwnerKey "Software\Uneekor\Link\ViewSetup"

[Tasks]
Name: "linkview"; Description: "Allow this Windows user to install VIEW from the paired phone without further administrator prompts"; Flags: unchecked; Check: OfferLinkView

[Files]
Source: "{#ViewDeploy}\Launcher\UneekorLauncher.exe"; DestDir: "{#ViewHome}\Launcher"; Tasks: linkview; Flags: signcheck; Check: InstallingLinkView
Source: "{#ViewDeploy}\Launcher\UneekorLauncher.dll"; DestDir: "{#ViewHome}\Launcher"; Tasks: linkview; Flags: signcheck; Check: InstallingLinkView
Source: "{#ViewDeploy}\Launcher\*"; Excludes: "\UneekorLauncher.exe,\UneekorLauncher.dll,*.pdb"; DestDir: "{#ViewHome}\Launcher"; Tasks: linkview; Flags: recursesubdirs createallsubdirs; Check: InstallingLinkView
Source: "{#ViewDeploy}\RefineUpdater\UneekorRefineUpdater.exe"; DestDir: "{#ViewHome}\RefineUpdater"; Tasks: linkview; Flags: signcheck; Check: InstallingLinkView
Source: "{#ViewDeploy}\RefineUpdater\UneekorRefineUpdater.dll"; DestDir: "{#ViewHome}\RefineUpdater"; Tasks: linkview; Flags: signcheck; Check: InstallingLinkView
Source: "{#ViewDeploy}\RefineUpdater\UneekorRefineUpdater.deps.json"; DestDir: "{#ViewHome}\RefineUpdater"; Tasks: linkview; Check: InstallingLinkView
Source: "{#ViewDeploy}\RefineUpdater\UneekorRefineUpdater.runtimeconfig.json"; DestDir: "{#ViewHome}\RefineUpdater"; Tasks: linkview; Check: InstallingLinkView

[Code]
var
  LinkViewSelected: Boolean;
  LinkViewCreated: Boolean;
  LinkViewOwner: String;

function LinkViewLauncherDir(Param: String): String;
begin
  Result := ExpandConstant('{app}\Launcher');
  if LinkViewSelected or (IsWin64 and RegValueExists(HKLM64, '{#ViewOwnerKey}', 'Owner') and
    FileExists(ExpandConstant('{#ViewHome}\Launcher\UneekorLauncher.exe'))) then
    Result := ExpandConstant('{#ViewHome}\Launcher');
end;

function OfferLinkView: Boolean;
begin
  Result := IsWin64 and IsAdminInstallMode and (not WizardSilent) and
    (not RegKeyExists(HKLM64, '{#ViewOwnerKey}')) and
    (not DirExists(ExpandConstant('{#ViewHome}')));
end;

function InstallingLinkView: Boolean;
begin
  Result := LinkViewSelected or (OfferLinkView and WizardIsTaskSelected('linkview'));
end;

function LinkViewSid: String;
var
  Output: TExecOutput;
  ExitCode, I: Integer;
  Line: String;
begin
  Result := '';
  if not ExecAndCaptureOutput(ExpandConstant('{sys}\whoami.exe'), '/user /fo csv /nh',
    ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, ExitCode, Output) then Exit;
  if (ExitCode <> 0) or Output.Error or (GetArrayLength(Output.StdOut) <> 1) then Exit;
  Line := Trim(Output.StdOut[0]);
  I := Pos(',"S-1-', Line);
  if (I = 0) or (Copy(Line, Length(Line), 1) <> '"') then Exit;
  Result := Copy(Line, I + 2, Length(Line) - I - 2);
  for I := 3 to Length(Result) do
    if Pos(Copy(Result, I, 1), '0123456789-') = 0 then Result := '';
end;

function ConfigureLinkView(const Operation, Owner: String): Boolean;
var
  ExitCode: Integer;
  Home: String;
begin
  Home := ExpandConstant('{#ViewHome}\RefineUpdater');
  Result := Exec(Home + '\UneekorRefineUpdater.exe', Operation + ' ' + Owner, Home,
    SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

<event('CurStepChanged')>
procedure LinkViewStep(Step: TSetupStep);
begin
  if Step = ssInstall then begin
    LinkViewSelected := (not WizardSilent) and WizardIsTaskSelected('linkview');
    if not LinkViewSelected then Exit;
    LinkViewOwner := LinkViewSid;
    { A fresh, administrator-owned tree only. Never merge into an unknown deployment. }
    if (LinkViewOwner = '') or (not OfferLinkView) then
      RaiseException('Unable to prepare the protected VIEW installation.');
    LinkViewCreated := CreateDir(ExpandConstant('{#ViewHome}'));
    if not LinkViewCreated then RaiseException('The protected VIEW directory is already in use.');
  end;
  { The Update script may launch the normal user process at ssPostInstall.
    Complete registration before that process reads the consent marker. }
  if (Step = ssPostInstall) and LinkViewSelected then begin
    if not RegWriteStringValue(HKLM64, '{#ViewOwnerKey}', 'Owner', LinkViewOwner) then
      RaiseException('Could not record the VIEW setup owner.');
    if not ConfigureLinkView('--enable-view', LinkViewOwner) then begin
      RegDeleteValue(HKLM64, '{#ViewOwnerKey}', 'Owner');
      RegDeleteKeyIfEmpty(HKLM64, '{#ViewOwnerKey}');
      RaiseException('Could not enable VIEW for this Windows user.');
    end;
  end;
end;

<event('DeinitializeSetup')>
procedure LinkViewCleanup;
begin
  if LinkViewCreated then RemoveDir(ExpandConstant('{#ViewHome}'));
end;

<event('CurUninstallStepChanged')>
procedure LinkViewRemove(Step: TUninstallStep);
var
  Owner: String;
begin
  if (Step <> usUninstall) or (not IsWin64) then Exit;
  if not RegQueryStringValue(HKLM64, '{#ViewOwnerKey}', 'Owner', Owner) then Exit;
  if (Owner = '') or (Owner <> LinkViewSid) or (not ConfigureLinkView('--disable-view', Owner)) then
    RaiseException('Could not remove the VIEW task. Check the signed-in user and active installs.');
  RegDeleteValue(HKLM64, '{#ViewOwnerKey}', 'Owner');
  RegDeleteKeyIfEmpty(HKLM64, '{#ViewOwnerKey}');
end;
