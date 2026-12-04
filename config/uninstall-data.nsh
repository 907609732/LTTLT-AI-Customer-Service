!include "nsDialogs.nsh"

!ifdef BUILD_UNINSTALLER
!define LINGTU_DATA_CLEANUP "${__FILEDIR__}\uninstall-data.ps1"
Var LingtuDeleteLocalData
Var LingtuDeleteLocalDataCheck

!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.LingtuDataPage un.LingtuDataPageLeave
!macroend

!macro customHeader
Function un.LingtuDataPage
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "卸载数据选项" "选择是否保留这台电脑上的灵兔数据"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 24u "默认保留本机数据，重新安装后可以继续使用。"
  Pop $0
  ${NSD_CreateCheckbox} 0 35u 100% 14u "同时删除灵兔的本机数据"
  Pop $LingtuDeleteLocalDataCheck
  ${If} $LingtuDeleteLocalData == ${BST_CHECKED}
    ${NSD_Check} $LingtuDeleteLocalDataCheck
  ${EndIf}
  ${NSD_CreateLabel} 10u 55u 92% 42u "包括默认数据目录中的店铺登录状态、设置、会话和知识库。删除后无法从本机恢复。"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function un.LingtuDataPageLeave
  ${NSD_GetState} $LingtuDeleteLocalDataCheck $LingtuDeleteLocalData
FunctionEnd
!macroend

!macro customUnInstall
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIf} $LingtuDeleteLocalData == ${BST_CHECKED}
    InitPluginsDir
    File "/oname=$PLUGINSDIR\lingtu-uninstall-data.ps1" "${LINGTU_DATA_CLEANUP}"
    ClearErrors
    ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\lingtu-uninstall-data.ps1"' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
      DetailPrint "部分本机数据未能删除。"
      MessageBox MB_OK|MB_ICONEXCLAMATION "部分本机数据未能删除，请关闭占用文件的程序后检查 %APPDATA%\yunduo-ui-restored。"
    ${Else}
      DetailPrint "已删除灵兔默认目录中的本机数据。"
    ${EndIf}
  ${EndIf}
!macroend
!endif
