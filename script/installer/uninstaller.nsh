; 卸载清理：删掉应用运行时写入的文件关联（ProgID / OpenWithProgids / 被抢的 .ext 默认值），
; 并删掉「已注册清单」，让下次安装重新注册。
;
; 为什么必须显式清理：electron-builder 只认识安装器自己写的 fileAssociations，
; 运行时注册的 73 个 yyc.workbench.preview.* 它不认识；而且**升级安装会先跑旧版卸载器**
; （include/installSection.nsh 里的 uninstallOldVersion），所以每次升级都会走到这里。
;
; 注意：customUnInstall 在「删除已安装文件」之前执行，$INSTDIR\resources 里的脚本此时还在。
!macro customUnInstall
  DetailPrint "Cleaning up file association registry entries..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\script\installer\cleanup-file-associations.ps1" -Uninstall -ManifestPath "$APPDATA\${PRODUCT_NAME}\file-associations.v1.json"'
  Pop $0
!macroend