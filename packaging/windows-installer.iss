; Inno Setup script for the Windows installer (built automatically by .github/workflows/build-desktop.yml)
#define AppName "Stem and Remix Studio"
#ifndef AppVersion
  #define AppVersion "0"
#endif
[Setup]
AppId={{3F1C8A52-7D4E-4B9A-A1C6-5E2D9B7F0C41}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Mira Gold's Writing Forge
AppPublisherURL=https://miragoldswritingforge.com
AppSupportURL=https://github.com/miragoldwrites/stem-and-remix-studio
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\installer
OutputBaseFilename=StemRemixStudio-windows-setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\{#AppName}.exe
LicenseFile=..\LICENSE

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "..\dist\{#AppName}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppName}.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppName}.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppName}.exe"; Description: "Open {#AppName} now"; Flags: nowait postinstall skipifsilent
Filename: "{app}\{#AppName}.exe"; Flags: nowait runasoriginaluser; Check: WizardSilent
