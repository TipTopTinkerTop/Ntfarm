; The Windows setup wizard. Built by installer/build.mjs, which passes VERSION, STAGE and OUT.
Unicode true
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"

!define NAME "AI Village Island"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\AIVillageIsland"
!define NODE_ARGS '--disable-warning=ExperimentalWarning "$INSTDIR\launcher.mjs"'

Name "${NAME}"
OutFile "${OUT}"
BrandingText "${NAME} ${VERSION}"
SetCompressor /SOLID lzma
RequestExecutionLevel user ; for this person only, so no administrator password is needed
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
InstallDirRegKey HKCU "Software\AIVillageIsland" "Folder"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "FileDescription" "${NAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" ""

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "side.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "side.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to ${NAME}"
!define MUI_WELCOMEPAGE_TEXT "This puts a small 3D island on your computer, where different AI models live together.$\r$\n$\r$\nEverything it needs is included. Your worlds stay on this computer. What villagers say and think goes to the AI services you choose.$\r$\n$\r$\nClick Next to continue."
!insertmacro MUI_PAGE_WELCOME
Page custom KeysShow KeysLeave
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE FolderLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Your island is ready"
!define MUI_FINISHPAGE_TEXT "You create your first world in your browser. A small window stays open while the village lives. Close it to stop.$\r$\n$\r$\nThe Start menu has the island, a demo and your AI keys."
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open the island now"
!define MUI_FINISHPAGE_RUN_FUNCTION StartVillage
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Put a shortcut on the desktop"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION DesktopShortcut
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Claude
Var OpenAI
Var Gemini
Var ClaudeKey
Var OpenAIKey
Var GeminiKey

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "${NAME} needs 64-bit Windows 10 or newer." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function OpenLink
  Pop $0
  ${NSD_GetText} $0 $1
  ${If} $1 == "Get a Claude key"
    ExecShell "open" "https://platform.claude.com/settings/keys"
  ${ElseIf} $1 == "Get an OpenAI key"
    ExecShell "open" "https://platform.openai.com/api-keys"
  ${ElseIf} $1 == "Get a Gemini key"
    ExecShell "open" "https://aistudio.google.com/apikey"
  ${Else}
    ExecShell "open" "https://ollama.com/download"
  ${EndIf}
FunctionEnd

!macro KeyRow Y LABEL LINK FIELD VALUE
  ${NSD_CreateLabel} 0 ${Y}u 60u 10u "${LABEL}"
  Pop $0
  ${NSD_CreatePassword} 62u ${Y}u 150u 12u "${VALUE}"
  Pop ${FIELD}
  ${NSD_CreateLink} 220u ${Y}u 80u 10u "${LINK}"
  Pop $0
  SetCtlColors $0 0B5FA5 transparent
  ${NSD_OnClick} $0 OpenLink
!macroend

Function KeysShow
  !insertmacro MUI_HEADER_TEXT "Choose your AI models" "Fill in the services you want. You can skip this and add keys later."
  nsDialogs::Create 1018
  Pop $0
  StrCpy $2 "Paste a key for each AI service you use. They charge you for what the villagers use.$\r$\nThe village stops for the day at about $$2 unless you change that."
  ${If} ${FileExists} "$LOCALAPPDATA\${NAME}\.env"
    StrCpy $2 "You already have settings from before. Leave a field empty to keep the key you have."
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 26u $2
  Pop $0
  !insertmacro KeyRow 32 "Claude key" "Get a Claude key" $Claude $ClaudeKey
  !insertmacro KeyRow 50 "OpenAI key" "Get an OpenAI key" $OpenAI $OpenAIKey
  !insertmacro KeyRow 68 "Gemini key" "Get a Gemini key" $Gemini $GeminiKey
  ${NSD_CreateLabel} 0 88u 100% 28u "No key? Ollama runs free models on your own computer, and the island finds it.$\r$\nIn its settings, set the context length to 16k or more.$\r$\nOr try the demo in the Start menu, which needs no AI at all."
  Pop $0
  ${NSD_CreateLink} 0 118u 100u 10u "Get Ollama"
  Pop $0
  SetCtlColors $0 0B5FA5 transparent
  ${NSD_OnClick} $0 OpenLink
  nsDialogs::Show
FunctionEnd

Function KeysLeave
  ${NSD_GetText} $Claude $ClaudeKey
  ${NSD_GetText} $OpenAI $OpenAIKey
  ${NSD_GetText} $Gemini $GeminiKey
FunctionEnd

; Never mix with, or later remove, someone else's files.
Function FolderLeave
  ${If} ${FileExists} "$INSTDIR\*.*"
  ${AndIfNot} ${FileExists} "$INSTDIR\launcher.mjs"
    ${DirState} "$INSTDIR" $0
    ${If} $0 == 1
      MessageBox MB_ICONEXCLAMATION "That folder already holds other files. Please choose an empty or new folder."
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function StartVillage
  Exec '"$INSTDIR\node.exe" ${NODE_ARGS}'
FunctionEnd
Function DesktopShortcut
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\node.exe" '${NODE_ARGS}' "$INSTDIR\icon.ico"
FunctionEnd

!macro WaitUntilClosed UN
Function ${UN}WaitUntilClosed
  again:
  ${If} ${FileExists} "$INSTDIR\node.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\node.exe" a
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "The village is still running. Close its window, then click Retry." /SD IDCANCEL IDRETRY again
      Abort "The village is still running."
    ${EndIf}
    FileClose $0
  ${EndIf}
FunctionEnd
!macroend
!insertmacro WaitUntilClosed ""
!insertmacro WaitUntilClosed "un."

Section "Install"
  Call WaitUntilClosed
  ${If} ${FileExists} "$INSTDIR\launcher.mjs"
    RMDir /r "$INSTDIR\app" ; the program only; worlds and keys live elsewhere
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "${STAGE}/*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  InitPluginsDir
  FileOpen $0 "$PLUGINSDIR\keys.txt" w
  FileWrite $0 "$ClaudeKey$\n$OpenAIKey$\n$GeminiKey$\n"
  FileClose $0
  nsExec::ExecToLog '"$INSTDIR\node.exe" ${NODE_ARGS} --save-keys "$PLUGINSDIR\keys.txt"'
  Pop $0
  Delete "$PLUGINSDIR\keys.txt"
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Your keys could not be saved. You can add them later from the Start menu." /SD IDOK
  ${EndIf}

  CreateDirectory "$SMPROGRAMS\${NAME}"
  CreateShortcut "$SMPROGRAMS\${NAME}\${NAME}.lnk" "$INSTDIR\node.exe" '${NODE_ARGS}' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${NAME}\Demo without AI.lnk" "$INSTDIR\node.exe" '${NODE_ARGS} --demo' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${NAME}\AI keys and settings.lnk" "$INSTDIR\node.exe" '${NODE_ARGS} --edit-keys' "$SYSDIR\notepad.exe" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\${NAME}\Uninstall.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "Software\AIVillageIsland" "Folder" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINSTALL}" "EstimatedSize" $0
SectionEnd

Section "Uninstall"
  Call un.WaitUntilClosed
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\node-license.txt"
  Delete "$INSTDIR\launcher.mjs"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$DESKTOP\${NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${NAME}"
  DeleteRegKey HKCU "${UNINSTALL}"
  DeleteRegKey HKCU "Software\AIVillageIsland"
  ${If} ${FileExists} "$LOCALAPPDATA\${NAME}\*.*"
    MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "Also delete all your worlds and your AI keys?$\r$\n$\r$\nThis cannot be undone. Choose No to keep them for next time." /SD IDNO IDNO keep
    RMDir /r "$LOCALAPPDATA\${NAME}"
    keep:
  ${EndIf}
SectionEnd
