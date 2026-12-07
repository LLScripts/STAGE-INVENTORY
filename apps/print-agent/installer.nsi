Unicode true
ManifestDPIAware true
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\STAGE Print Agent"
Name "STAGE Print Agent 0.1.0"
OutFile "${STAGE_OUTPUT}"
XPStyle on

!include "MUI2.nsh"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"

Section "STAGE Print Agent" Main
  SectionIn RO
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "${STAGE_BINARY}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\STAGE Print Agent"
  CreateShortcut "$SMPROGRAMS\STAGE Print Agent\Agent starten.lnk" "$INSTDIR\StagePrintAgent.exe" "run"
  CreateShortcut "$SMPROGRAMS\STAGE Print Agent\Agent deinstallieren.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "DisplayName" "STAGE Print Agent"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\STAGE Print Agent\Agent starten.lnk"
  Delete "$SMPROGRAMS\STAGE Print Agent\Agent deinstallieren.lnk"
  RMDir "$SMPROGRAMS\STAGE Print Agent"
  Delete "$INSTDIR\StagePrintAgent.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StagePrintAgent"
SectionEnd
