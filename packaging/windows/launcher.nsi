; "Xoras Sentry.exe": opens the app in its own window with no black console behind it.
; Drop a folder on it, and it scans that folder in a text window that stays until Enter is pressed.
; The folder's name goes straight to Node, never through cmd.exe, so no name can be read as a command.
Unicode true
Name "Xoras Sentry"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "Xoras Sentry"
VIAddVersionKey "CompanyName" "XORAS Systems"
VIAddVersionKey "FileDescription" "Xoras Sentry"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "LegalCopyright" "MIT License"
!include "FileFunc.nsh"
Section
  ${GetParameters} $0
  StrCmp $0 "" app
  Exec '"$EXEDIR\node.exe" "$EXEDIR\packaging\app\drop_scan.cjs" --pause $0'
  Quit
app:
  nsExec::Exec '"$EXEDIR\node.exe" "$EXEDIR\packaging\app\main.cjs" --app --window'
  Pop $1
  StrCmp $1 "0" done
  MessageBox MB_OK|MB_ICONEXCLAMATION "Xoras Sentry could not start (code $1).$\r$\n$\r$\nRestart the computer and try again. If it still happens, run the installer again."
done:
SectionEnd
