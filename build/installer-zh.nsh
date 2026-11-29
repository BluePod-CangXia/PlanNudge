; 计划提醒（中文安装包）的自定义 NSIS 片段，由 electron-builder 的
; nsis.include 引入；真正的逻辑在 installer-shared.nsh。
!define PN_APP_LABEL "计划提醒"
!define PN_UNINSTALL_LABEL "卸载 ${PRODUCT_NAME}"
!define PN_LEGACY_MENU_DIR "PlanNudge 计划提醒"
!include "installer-shared.nsh"
