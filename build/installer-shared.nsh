; ---------------------------------------------------------------------------
; 共用 NSIS 片段：开始菜单文件夹里必须同时有「运行程序」和「卸载」两条快捷方式。
;
; 为什么不能只靠 electron-builder：它的 addStartMenuLink 只在「全新安装」
; （$keepShortcuts=false）时创建程序快捷方式；升级安装时只把旧位置的程序 lnk
; 改名，而 1.0.x 根本没有那个 lnk，于是升级完菜单文件夹里只剩下我们补的
; 卸载快捷方式（2026-11-29 用户反馈：开始菜单里只有「卸载 计划提醒」）。
; 所以这里无条件重建两条 lnk：路径、图标都和安装器自己建的一致，
; 装完一定能在开始菜单里直接启动程序。
;
; 不要给 lnk 写 AppUserModelID（SetLnkAUMI）：1.1.1 打了 AUMID 之后，
; Windows 的开始菜单把这两条 lnk 并成一条 AUMID 记录，名字还是开发期留下的
; 「Electron」，结果开始菜单里既搜不到「计划提醒」也搜不到「PlanNudge」
; （2026-11-29 第二次反馈）。应用运行时自己会 setAppUserModelId，
; 任务栏分组照样正常，快捷方式本身不需要这个属性。
;
; 语言相关的快捷方式名由 build/installer-zh.nsh / build/installer-en.nsh 提供
; （PN_APP_LABEL / PN_UNINSTALL_LABEL）；1.1.1 及更早版本用的开始菜单文件夹名由
; PN_LEGACY_MENU_DIR 提供，升级时清掉，免得开始菜单里出现重复项。
; ---------------------------------------------------------------------------

!macro pnMenuLink linkPath targetPath iconPath
  CreateShortCut "${linkPath}" "${targetPath}" "" "${iconPath}" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
!macroend

; 1.1.1 及更早：两条 lnk 放在 "$SMPROGRAMS\PlanNudge 计划提醒" 文件夹里。
; 1.1.2 起改成顶层两条（开始菜单里直接看到「计划提醒」，不用先展开文件夹）。
!macro pnRemoveLegacyMenu
  !ifdef PN_LEGACY_MENU_DIR
    Delete "$SMPROGRAMS\${PN_LEGACY_MENU_DIR}\${PN_APP_LABEL}.lnk"
    Delete "$SMPROGRAMS\${PN_LEGACY_MENU_DIR}\${PN_UNINSTALL_LABEL}.lnk"
    RMDir "$SMPROGRAMS\${PN_LEGACY_MENU_DIR}"
  !endif
!macroend

!macro customInstall
  !insertmacro pnRemoveLegacyMenu
  !insertmacro pnMenuLink "$SMPROGRAMS\${PN_APP_LABEL}.lnk" \
    "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !insertmacro pnMenuLink "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk" \
    "$INSTDIR\${UNINSTALL_FILENAME}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\${PN_APP_LABEL}.lnk"
  Delete "$SMPROGRAMS\${PN_UNINSTALL_LABEL}.lnk"
  !insertmacro pnRemoveLegacyMenu
!macroend
