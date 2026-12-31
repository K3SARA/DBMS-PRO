; Rainbow Distributors - NSIS Setup Installer Script
Unicode True

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Rainbow Distributors"
OutFile "..\release\Rainbow Distributors Setup 1.0.0.exe"
InstallDir "$LOCALAPPDATA\Programs\Rainbow Distributors"
InstallDirRegKey HKCU "Software\RainbowDistributors" "InstallDir"
RequestExecutionLevel user

; Icons
!define MUI_ICON "..\release\.icon-ico\icon.ico"
!define MUI_UNICON "..\release\.icon-ico\icon.ico"

; Modern UI Settings
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to Rainbow Distributors Setup"
!define MUI_WELCOMEPAGE_TEXT "This will install Rainbow Distributors on your computer.$\r$\n$\r$\nIt is recommended that you close all other applications before continuing.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Rainbow Distributors.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Rainbow Distributors"

; Pages
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; Language
!insertmacro MUI_LANGUAGE "English"

; Version Info
VIProductVersion "1.0.0.0"
VIAddVersionKey "ProductName" "Rainbow Distributors"
VIAddVersionKey "CompanyName" "Rainbow Distributors"
VIAddVersionKey "LegalCopyright" "Copyright © 2026 Rainbow Distributors"
VIAddVersionKey "FileDescription" "Rainbow Distributors Offline Setup"
VIAddVersionKey "FileVersion" "1.0.0.0"
VIAddVersionKey "ProductVersion" "1.0.0.0"

Section "Install" SecInstall
    SetOutPath "$INSTDIR"
    
    ; Copy all packaged files
    File /r "..\release\win-unpacked\*.*"
    
    ; Ensure .prisma hidden folder is explicitly included
    SetOutPath "$INSTDIR\resources\node_modules\.prisma"
    File /r "..\release\win-unpacked\resources\node_modules\.prisma\*.*"
    SetOutPath "$INSTDIR"
    
    ; Write the installation path into the registry
    WriteRegStr HKCU "Software\RainbowDistributors" "InstallDir" "$INSTDIR"
    
    ; Create uninstaller
    WriteUninstaller "$INSTDIR\Uninstall Rainbow Distributors.exe"
    
    ; Shortcuts in Start Menu
    CreateDirectory "$SMPROGRAMS\Rainbow Distributors"
    CreateShortcut "$SMPROGRAMS\Rainbow Distributors\Rainbow Distributors.lnk" "$INSTDIR\Rainbow Distributors.exe" "" "$INSTDIR\Rainbow Distributors.exe" 0
    CreateShortcut "$SMPROGRAMS\Rainbow Distributors\Uninstall Rainbow Distributors.lnk" "$INSTDIR\Uninstall Rainbow Distributors.exe" "" "$INSTDIR\Uninstall Rainbow Distributors.exe" 0
    
    ; Shortcut on Desktop
    CreateShortcut "$DESKTOP\Rainbow Distributors.lnk" "$INSTDIR\Rainbow Distributors.exe" "" "$INSTDIR\Rainbow Distributors.exe" 0
    
    ; Add/Remove Programs Registry Entries
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "DisplayName" "Rainbow Distributors"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "DisplayVersion" "1.0.0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "Publisher" "Rainbow Distributors"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "DisplayIcon" "$INSTDIR\Rainbow Distributors.exe,0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "UninstallString" '"$INSTDIR\Uninstall Rainbow Distributors.exe"'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "QuietUninstallString" '"$INSTDIR\Uninstall Rainbow Distributors.exe" /S'
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "NoModify" 1
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors" "NoRepair" 1
SectionEnd

Section "Uninstall"
    ; Remove desktop shortcut
    Delete "$DESKTOP\Rainbow Distributors.lnk"
    
    ; Remove Start Menu shortcuts
    Delete "$SMPROGRAMS\Rainbow Distributors\Rainbow Distributors.lnk"
    Delete "$SMPROGRAMS\Rainbow Distributors\Uninstall Rainbow Distributors.lnk"
    RMDir "$SMPROGRAMS\Rainbow Distributors"
    
    ; Remove registry keys
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RainbowDistributors"
    DeleteRegKey HKCU "Software\RainbowDistributors"
    
    ; Remove installed files and folder
    RMDir /r "$INSTDIR"
SectionEnd

