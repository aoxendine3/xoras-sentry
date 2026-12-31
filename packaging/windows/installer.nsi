; The Windows installer: normal screens, no administrator password, its own Node inside, and an entry in
; Settings > Apps so it can be removed like any other app.
Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"

!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\XorasSentry"
Name "Xoras Sentry"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Xoras Sentry"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
RequestExecutionLevel user
ManifestDPIAware true
BrandingText "XORAS Systems"
VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "Xoras Sentry"
VIAddVersionKey "CompanyName" "XORAS Systems"
VIAddVersionKey "FileDescription" "Xoras Sentry Setup"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "ProductVersion" "${VER}"
VIAddVersionKey "LegalCopyright" "MIT License"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ART}/side.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ART}/side.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${ART}/head.bmp"
!define MUI_HEADERIMAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_WELCOMEPAGE_TITLE "Install Xoras Sentry"
!define MUI_WELCOMEPAGE_TEXT "Xoras Sentry checks your project folders for passwords, keys and risky code before you share them.$\r$\n$\r$\nYour data is yours. Scans run on this computer, and your files are not uploaded.$\r$\n$\r$\nNothing else is needed. It takes about a minute.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_TITLE "Xoras Sentry is ready"
!define MUI_FINISHPAGE_TEXT "You can open it from the Start menu or the Desktop.$\r$\n$\r$\nTo scan one folder quickly, drop it onto the Desktop icon.$\r$\n$\r$\nTo remove it later, go to Settings, then Apps."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Xoras Sentry.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Xoras Sentry now"
!define MUI_FINISHPAGE_NOREBOOTSUPPORT

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${STAGE}\LICENSE"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Xoras Sentry needs a 64-bit version of Windows 10 or 11."
    Abort
  ${EndIf}
FunctionEnd

!macro CloseApp
  ; Only the copy in this folder, matched by its full path.
  nsExec::Exec 'powershell.exe -NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq \"$INSTDIR\node.exe\" } | Stop-Process -Force"'
  Pop $0
  Sleep 400
!macroend

; An update removes only the folders this installer made, so nothing left from the old version is run.
!macro RemoveFiles
  RMDir /r "$INSTDIR\bin"
  RMDir /r "$INSTDIR\packages"
  RMDir /r "$INSTDIR\packaging"
  RMDir /r "$INSTDIR\lab"
  RMDir /r "$INSTDIR\rules"
  RMDir /r "$INSTDIR\tools"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\Xoras Sentry.exe"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\.sentry-schema.json"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\NODE-LICENSE.txt"
  Delete "$INSTDIR\NOTICE"
  Delete "$INSTDIR\SECURITY.md"
  Delete "$INSTDIR\SECURITY_MODEL.md"
!macroend

Section "Xoras Sentry" Main
  SectionIn RO
  !insertmacro CloseApp
  !insertmacro RemoveFiles
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Xoras Sentry.lnk" "$INSTDIR\Xoras Sentry.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Xoras Sentry"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "${KEY}" "Publisher" "XORAS Systems"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Xoras Sentry.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "${KEY}" "URLInfoAbout" "https://github.com/aoxendine3/xoras-sentry"
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Desktop icon" Desk
  CreateShortcut "$DESKTOP\Xoras Sentry.lnk" "$INSTDIR\Xoras Sentry.exe"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${Main} "The app, with everything it needs."
  !insertmacro MUI_DESCRIPTION_TEXT ${Desk} "An icon on the Desktop. You can also drop a folder on it to scan it."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  !insertmacro CloseApp
  !insertmacro RemoveFiles
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR" ; only if nothing of yours is in it
  Delete "$SMPROGRAMS\Xoras Sentry.lnk"
  Delete "$DESKTOP\Xoras Sentry.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
