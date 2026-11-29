; ---------------------------------------------------------------------------
; 共用 NSIS 片段：开始菜单文件夹里必须同时有「运行程序」和「卸载」两条快捷方式。
;
; 为什么不能只靠 electron-builder：它的 addStartMenuLink 只在「全新安装」
; （$keepShortcuts=false）时创建程序快捷方式；升级安装时只把旧位置的程序 lnk
; 改名，而 1.0.x 根本没有那个 lnk，于是升级完菜单文件夹里只剩下我们补的
; 卸载快捷方式（2026-11-29 用户反馈：开始菜单里只有「卸载 计划提醒」）。
; 所以这里无条件重建两条 lnk：路径、图标、AppUserModelID 都和安装器自己建的一致，
; 装完一定能在开始菜单里直接启动程序。
;
; 语言相关的快捷方式名由 build/installer-zh.nsh / build/installer-en.nsh 提供
; （PN_APP_LABEL / PN_UNINSTALL_LABEL）；MENU_FILENAME 来自 electron-builder 的 menuCategory。
; ---------------------------------------------------------------------------

!macro pnMenuLink linkPath targetPath iconPath
  CreateShortCut "${linkPath}" "${targetPath}" "" "${iconPath}" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "${linkPath}" "${APP_ID}"
!macroend

!macro customInstall
  !ifdef MENU_FILENAME
    CreateDirectory "$SMPROGRAMS\${MENU_FILENAME}"
    !insertmacro pnMenuLink "$SMPROGRAMS\${MENU_FILENAME}\${PN_APP_LABEL}.lnk" \
      "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !insertmacro pnMenuLink "$SMPROGRAMS\${MENU_FILENAME}\${PN_UNINSTALL_LABEL}.lnk" \
      "$INSTDIR\${UNINSTALL_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !else
    !insertmacro pnMenuLink "$SMPROGRAMS\${PN_APP_LABEL}.lnk" \
      "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !insertmacro pnMenuLink "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk" \
      "$INSTDIR\${UNINSTALL_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !endif
!macroend

!macro customUnInstall
  !ifdef MENU_FILENAME
    Delete "$SMPROGRAMS\${MENU_FILENAME}\${PN_APP_LABEL}.lnk"
    Delete "$SMPROGRAMS\${MENU_FILENAME}\${PN_UNINSTALL_LABEL}.lnk"
    RMDir "$SMPROGRAMS\${MENU_FILENAME}"
  !else
    Delete "$SMPROGRAMS\${PN_APP_LABEL}.lnk"
    Delete "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk"
  !endif
!macroend
