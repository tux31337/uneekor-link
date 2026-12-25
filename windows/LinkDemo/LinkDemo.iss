; Internal, interactive installation. Keep the signed production Setup separate.
#define Home "{commonpf64}\Uneekor Link Demo"
#define Name "Uneekor Launcher 3.0.4 - Link Demo"
#define WebKey "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

[Setup]
AppId=UneekorLinkDemo025
AppName={#Name}
AppVersion=3.0.4
AppVerName={#Name}
DefaultDirName={#Home}
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
UsePreviousAppDir=no
UsePreviousTasks=no
PrivilegesRequired=admin
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
MinVersion=10.0.17763
UninstallDisplayIcon={app}\Launcher\UneekorLauncher.exe
OutputDir={#Stage}\Installer
OutputBaseFilename=UneekorLauncher-3.0.4-LinkDemo-Setup
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=no
RestartApplications=no
SetupLogging=yes
AppMutex=UneekorLinkDemo025.Setup

[Languages]
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"

[Dirs]
Name: "C:\Uneekor"; Flags: uninsneveruninstall

[Files]
Source: "{#Stage}\Deploy\Launcher\*"; DestDir: "{app}\Launcher"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Stage}\Deploy\Agent\*"; DestDir: "{app}\Agent"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Stage}\Deploy\RefineUpdater\*"; Excludes: "\demo-bundle.sig"; DestDir: "{app}\RefineUpdater"; Flags: ignoreversion
Source: "{#Stage}\Deploy\RefineUpdater\demo-bundle.sig"; DestDir: "{app}\RefineUpdater"; Flags: ignoreversion; AfterInstall: EnableDemo

[Icons]
Name: "{autodesktop}\Uneekor Link Demo"; Filename: "{app}\Launcher\UneekorLauncher.exe"; WorkingDir: "{app}\Launcher"
Name: "{autoprograms}\Uneekor Link Demo"; Filename: "{app}\Launcher\UneekorLauncher.exe"; WorkingDir: "{app}\Launcher"

[Messages]
ReadyLabel1=시연용 런처와 Link Agent를 설치합니다.
ReadyLabel2a=이 Windows 계정에서 휴대폰 등록 후 소유자가 요청하면 VIEW 2026.7.30 설치와 Refine+ 2.4.2에서 2.4.3으로의 업데이트를 추가 승인 없이 실행합니다.%n%n기존 PC 등록과 수신 파일은 유지됩니다. 동의하면 설치를 누르세요.
FinishedLabel=바탕 화면의 Uneekor Link Demo를 일반 권한으로 여세요. 시연할 때 런처 설정의 Uneekor Link에서 휴대폰을 등록할 수 있습니다.

[Code]
var
  Registered, Completed: Boolean;

function InitializeSetup: Boolean;
begin
  Result := not WizardSilent;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  FindRec: TFindRec;
  Version: String;
begin
  Result := '';
  if (CompareText(ExpandConstant('{app}'), ExpandConstant('{#Home}')) <> 0) or
     (CompareText(ExtractFileDrive(ExpandConstant('{app}')), 'C:') <> 0) or
     DirExists(ExpandConstant('{#Home}')) or
     RegKeyExists(HKLM64, 'Software\Uneekor\Link\Demo025') then
    Result := '시연용 설치 경로 또는 권한 설정이 이미 있거나 올바르지 않습니다. 기존 설치를 먼저 확인하세요.'
  else if not FindFirst(ExpandConstant('{commonpf64}\dotnet\shared\Microsoft.WindowsDesktop.App\8.0.*'), FindRec) then
    Result := 'Microsoft .NET 8 Desktop Runtime (x64)이 필요합니다.'
  else begin
    FindClose(FindRec);
    if not (RegQueryStringValue(HKLM32, '{#WebKey}', 'pv', Version) or
            RegQueryStringValue(HKCU32, '{#WebKey}', 'pv', Version)) or (Version = '') or (Version = '0.0.0.0') then
      Result := 'Microsoft Edge WebView2 Runtime이 필요합니다.';
  end;
end;

function Configure(const Operation: String): Boolean;
var
  Dir: String;
  Code: Integer;
begin
  Dir := ExpandConstant('{#Home}\RefineUpdater');
  Result := Exec(Dir + '\UneekorRefineUpdater.exe', Operation + ' {#Pin}', Dir,
                 SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  Log(Format('Link Demo %s (%d)', [Operation, Code]));
end;

procedure EnableDemo;
begin
  Registered := Configure('--enable-demo');
  if not Registered then
    RaiseException('권한 설정에 실패했습니다. 콘솔 로그인 계정과 관리자 계정이 같아야 합니다. 설치 로그를 확인하세요.');
end;

procedure CurStepChanged(Step: TSetupStep);
begin
  if Step = ssPostInstall then Completed := True;
end;

procedure DeinitializeSetup;
begin
  if Registered and (not Completed) then Configure('--disable-demo');
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if (Step = usUninstall) and (not Configure('--disable-demo')) then
    RaiseException('사용자 또는 작업 상태를 확인하세요. 게임 설치가 끝난 뒤 시연용 런처를 종료하고 같은 계정으로 제거하세요.');
end;
