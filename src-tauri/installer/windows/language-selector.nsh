; Show every language in the Unicode installer and help users before a locale is selected.
!define MUI_LANGDLL_ALLLANGUAGES
!define MUI_LANGDLL_ALWAYSSHOW
!define MUI_LANGDLL_WINDOWTITLE "Waftmail · 安装语言 / Installer language"
!define MUI_LANGDLL_INFO "请选择语言 / Choose a language"

; Register the unpackaged notification sender before Waft queries its first-run permission.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\AppUserModelId\${BUNDLEID}" "DisplayName" "${PRODUCTNAME}"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\AppUserModelId\${BUNDLEID}" "DisplayName"
  DeleteRegKey /ifempty SHCTX "Software\Classes\AppUserModelId\${BUNDLEID}"
!macroend
