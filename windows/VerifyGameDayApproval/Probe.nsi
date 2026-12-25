; No game files, external commands, user settings or registry writes.
Unicode true
Name "Uneekor Link 025 approval check"
OutFile "${OUTPUT}"
!ifdef ELEVATED
    RequestExecutionLevel admin
!else
    RequestExecutionLevel user
!endif

Function .onInit
    IfSilent +3
        SetErrorLevel 21
        Quit
FunctionEnd

Section
    UserInfo::GetAccountType
    Pop $0
    !ifdef ELEVATED
        StrCmp $0 "Admin" +3
    !else
        StrCmp $0 "User" +3
    !endif
        SetErrorLevel 22
        Quit
    System::Call 'kernel32::GetCurrentProcessId() i .r0'
    System::Call 'kernel32::ProcessIdToSessionId(i r0, *i .r1) i .r2'
    StrCmp $2 1 +3
        SetErrorLevel 23
        Quit
    ReadINIStr $3 "$EXEDIR\expected.ini" "Trial" "Session"
    StrCmp $1 $3 +3
        SetErrorLevel 24
        Quit
    ReadRegStr $4 HKCU "Volatile Environment" "USERPROFILE"
    StrCmp $4 "" badProfile
    ReadINIStr $5 "$EXEDIR\expected.ini" "Trial" "Profile"
    StrCmp $4 $5 +3
    badProfile:
        SetErrorLevel 25
        Quit
    SetErrorLevel 0
SectionEnd
