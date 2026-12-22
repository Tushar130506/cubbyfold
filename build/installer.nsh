; The packager keeps a second copy of the installer for automatic updates, which this app does not have.
; Remove that one file, then its folder if nothing else is in it.
!macro customInstall
  Delete "$LOCALAPPDATA\cubbyfold-updater\installer.exe"
  RMDir "$LOCALAPPDATA\cubbyfold-updater"
!macroend
