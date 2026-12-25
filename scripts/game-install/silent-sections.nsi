Unicode true
Name "Silent page and section check"
OutFile "silent-sections.exe"
RequestExecutionLevel user
InstallDir "$EXEDIR\default"
Page directory OnPagePre OnPageShow OnPageLeave
Page instfiles
Var Seen

; Mirrors the location of the Setup page callbacks. No external commands,
; file, registry, process or network operations in this fixture.
Function OnPagePre
    StrCpy $Seen 1
FunctionEnd
Function OnPageShow
    StrCpy $Seen 1
FunctionEnd
Function OnPageLeave
    StrCpy $Seen 1
FunctionEnd
Function .onInit
    StrCpy $Seen 0
FunctionEnd
Section MainSection
    StrCmp $Seen 0 +3
    SetErrorLevel 21
    Quit
    IfSilent +3
    SetErrorLevel 22
    Quit
    StrCpy $Seen 2
SectionEnd
Section -Registration
    StrCmp $Seen 2 +3
    SetErrorLevel 23
    Quit
    StrCmp "$INSTDIR" "$EXEDIR\default" defaultDir
    StrCmp "$INSTDIR" "$EXEDIR\custom dir" customDir
    SetErrorLevel 24
    Quit
defaultDir:
    SetErrorLevel 10
    Quit
customDir:
    SetErrorLevel 11
SectionEnd
