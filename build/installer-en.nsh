; PlanNudge (English installer) custom NSIS fragment, pulled in by
; electron-builder's nsis.include; the actual logic lives in installer-shared.nsh.
!define PN_APP_LABEL "PlanNudge"
!define PN_UNINSTALL_LABEL "Uninstall ${PRODUCT_NAME}"
!define PN_LEGACY_MENU_DIR "PlanNudge"
!include "installer-shared.nsh"
