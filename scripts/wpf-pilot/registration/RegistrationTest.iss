#define TestName "UneekorLauncherRegistrationTest"
#define TestTitle "Uneekor Launcher Registration Test"

[Setup]
AppId={{7BFCBD96-9121-432B-B2E2-EB8DB870412C}
AppName={#TestTitle}
AppVersion=1.0
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={commonpf64}\{#TestName}
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=no
CloseApplications=no
RestartApplications=no
OutputBaseFilename=RegistrationTestSetup
OutputDir=.

[Files]
Source: "RegistrationTest.exe"; DestDir: "{app}"; Flags: ignoreversion

[Code]
const
  ServiceKey = 'SYSTEM\CurrentControlSet\Services\{#TestName}';

function ServicePath: String;
begin
  Result := ExpandConstant('{commonpf64}\{#TestName}\RegistrationTest.exe');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if RegKeyExists(HKLM64, ServiceKey) or DirExists(ExtractFileDir(ServicePath)) or
     (CompareText(ExpandConstant('{app}'), ExtractFileDir(ServicePath)) <> 0) then
    Result := 'Test service or installation directory already exists, or the path is invalid.';
end;

function ServiceControl(Args: String): Integer;
var
  Code: Integer;
begin
  if not Exec(ExpandConstant('{sys}\sc.exe'), Args, '', SW_HIDE, ewWaitUntilTerminated, Code) then
    RaiseException(SysErrorMessage(Code));
  Result := Code;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if CurStep <> ssPostInstall then exit;
  { Register only. No automatic start and no elevated service account. }
  Code := ServiceControl('create {#TestName} binPath= "\"' + ServicePath +
    '\"" start= demand obj= "NT AUTHORITY\LocalService" DisplayName= "{#TestTitle}"');
  if Code <> 0 then RaiseException('Test service registration failed. ' + SysErrorMessage(Code));
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ImagePath: String;
  Code: Integer;
begin
  if (CurUninstallStep <> usUninstall) or not RegKeyExists(HKLM64, ServiceKey) then exit;
  if not RegQueryStringValue(HKLM64, ServiceKey, 'ImagePath', ImagePath) or
     (CompareText(ImagePath, '"' + ServicePath + '"') <> 0) then
    RaiseException('The registered service does not belong to this test.');
  Code := ServiceControl('stop {#TestName}');
  if (Code <> 0) and (Code <> 1062) then RaiseException(SysErrorMessage(Code));
  Code := ServiceControl('delete {#TestName}');
  if Code <> 0 then RaiseException(SysErrorMessage(Code));
end;
