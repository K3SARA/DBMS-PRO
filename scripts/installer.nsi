; DBMS Pro - NSIS Setup Installer Script
Unicode True

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "DBMS Pro"
OutFile "..\release\DBMS Pro Setup 1.0.0.exe"
InstallDir "$LOCALAPPDATA\Programs\DBMS Pro"
InstallDirRegKey HKCU "Software\DBMSPro" "InstallDir"
RequestExecutionLevel user

; Icons
!define MUI_ICON "..\release\.icon-ico\icon.ico"
!define MUI_UNICON "..\release\.icon-ico\icon.ico"

; Modern UI Settings
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to DBMS Pro Setup"
!define MUI_WELCOMEPAGE_TEXT "This will install DBMS Pro on your computer.$\r$\n$\r$\nIt is recommended that you close all other applications before continuing.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\DBMS Pro.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch DBMS Pro"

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
VIAddVersionKey "ProductName" "DBMS Pro"
VIAddVersionKey "CompanyName" "DBMS Pro"
VIAddVersionKey "LegalCopyright" "Copyright © 2026 DBMS Pro"
VIAddVersionKey "FileDescription" "DBMS Pro Offline Setup"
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
    WriteRegStr HKCU "Software\DBMSPro" "InstallDir" "$INSTDIR"
    
    ; Create uninstaller
    WriteUninstaller "$INSTDIR\Uninstall DBMS Pro.exe"
    
    ; Shortcuts in Start Menu
    CreateDirectory "$SMPROGRAMS\DBMS Pro"
    CreateShortcut "$SMPROGRAMS\DBMS Pro\DBMS Pro.lnk" "$INSTDIR\DBMS Pro.exe" "" "$INSTDIR\DBMS Pro.exe" 0
    CreateShortcut "$SMPROGRAMS\DBMS Pro\Uninstall DBMS Pro.lnk" "$INSTDIR\Uninstall DBMS Pro.exe" "" "$INSTDIR\Uninstall DBMS Pro.exe" 0
    
    ; Shortcut on Desktop
    CreateShortcut "$DESKTOP\DBMS Pro.lnk" "$INSTDIR\DBMS Pro.exe" "" "$INSTDIR\DBMS Pro.exe" 0
    
    ; Add/Remove Programs Registry Entries
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "DisplayName" "DBMS Pro"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "DisplayVersion" "1.0.0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "Publisher" "DBMS Pro"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "DisplayIcon" "$INSTDIR\DBMS Pro.exe,0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "UninstallString" '"$INSTDIR\Uninstall DBMS Pro.exe"'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "QuietUninstallString" '"$INSTDIR\Uninstall DBMS Pro.exe" /S'
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "NoModify" 1
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro" "NoRepair" 1
SectionEnd

Section "Uninstall"
    ; Remove desktop shortcut
    Delete "$DESKTOP\DBMS Pro.lnk"
    
    ; Remove Start Menu shortcuts
    Delete "$SMPROGRAMS\DBMS Pro\DBMS Pro.lnk"
    Delete "$SMPROGRAMS\DBMS Pro\Uninstall DBMS Pro.lnk"
    RMDir "$SMPROGRAMS\DBMS Pro"
    
    ; Remove registry keys
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DBMSPro"
    DeleteRegKey HKCU "Software\DBMSPro"
    
    ; Remove installed files and folder
    RMDir /r "$INSTDIR"
SectionEnd

