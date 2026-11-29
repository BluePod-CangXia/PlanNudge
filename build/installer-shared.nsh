; ---------------------------------------------------------------------------
; 共用 NSIS 片段：在开始菜单里给卸载程序补一个快捷方式。
;
; electron-builder 提供两个插入点（见 templates/nsis/installSection.nsh 与
; uninstaller.nsh）：
;   customInstall    —— 装完文件、建好桌面 / 开始菜单快捷方式之后执行
;   customUnInstall  —— 卸载程序删除文件之前执行（此时 $newStartMenuLink 已算好）
;
; 语言相关的快捷方式名由 build/installer-zh.nsh / build/installer-en.nsh 里的
; PN_UNINSTALL_LABEL 提供；MENU_FILENAME 来自 electron-builder 的 menuCategory。
; ---------------------------------------------------------------------------

!macro customInstall
  !ifdef MENU_FILENAME
    CreateDirectory "$SMPROGRAMS\${MENU_FILENAME}"
    CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\${PN_UNINSTALL_LABEL}.lnk" \
      "$INSTDIR\${UNINSTALL_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  !else
    CreateShortCut "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk" \
      "$INSTDIR\${UNINSTALL_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  !endif
!macroend

!macro customUnInstall
  !ifdef MENU_FILENAME
    Delete "$SMPROGRAMS\${MENU_FILENAME}\${PN_UNINSTALL_LABEL}.lnk"
  !else
    Delete "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk"
  !endif
!macroend
