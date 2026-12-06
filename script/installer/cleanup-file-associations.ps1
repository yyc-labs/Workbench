<#
  文件关联注册表维护 / 清理（只碰能证明属于本应用（Workbench）的键）。

  两种模式：
    - 维护（默认）：应用启动时每个版本跑一次。把历史版本抢走的 .ext (默认) 值还原成系统原生行为，
      同时清掉旧版 ProgID 残留；保留安装器合法注册的文档类型默认关联。
    - 卸载（-Uninstall）：删掉本应用写过的全部 ProgID、(默认) 值与 OpenWithProgids 值。

  “属于本应用”的判定：
    1. ProgID 以 yyc.workbench. 开头（当前命名空间，无条件属于我们）；
    2. 或 ProgID 以 Workbench. 开头、或命中历史通用名（Text File / Config File …），
       且它的 shell\open\command 指向本 exe —— 通用名可能是别的应用在用，必须用 exe 路径证实。

  用法：
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File cleanup-file-associations.ps1 [-Uninstall] [-ExeName Workbench.exe]
#>
[CmdletBinding()]
param(
  [switch]$Uninstall,
  [string]$ExeName = 'Workbench.exe',
  # 应用的注册表写入清单（uninstall 时删掉）：安装器是「先卸载再安装」，
  # 清单留在磁盘上会让新版本误以为注册表还是完整的（同版本修复安装就会漏注册）。
  [string]$ManifestPath = ''
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$ClassesRoot = 'HKCU:\Software\Classes'
$ClassesRootNative = 'HKEY_CURRENT_USER\Software\Classes'
$CurrentPrefix = 'yyc.workbench.'
$LegacyPrefixes = @('Workbench.')
$LegacyGenericProgIds = @('Markdown Document', 'Text File', 'Config File', 'Stylesheet', 'Source Code')
# 安装器合法注册的双击默认类型：维护模式不动它们的 (默认) 值。
$KeepDefaultExtensions = @('md', 'markdown', 'mdx', 'mdc', 'yscene')
# 安装器 fileAssociations 写的类型级 ProgID（与 electron-builder.yml 一致）：维护模式同样不删。
# 运行时只重建 yyc.workbench.preview.*，这三个删了不会有人补写，只会把 (默认) 值变成悬空引用：
# 图标回落、双击报错，表现为「装完图标正常，启动一次就消失」。卸载模式照旧一并清掉。
$KeepMaintenanceProgIds = @('yyc.workbench.markdown', 'yyc.workbench.markdown-preview', 'yyc.workbench.yscene')

$script:removedDefaults = 0
$script:removedProgIds = 0
$script:removedOpenWithValues = 0

function Get-RegistryDefault([string]$keyPath) {
  $item = Get-Item -LiteralPath $keyPath -ErrorAction SilentlyContinue
  if (-not $item) { return $null }
  $value = $item.GetValue('', $null)
  if ($null -eq $value) { return $null }
  return [string]$value
}

# 删除 (默认) 值：PowerShell 的 Remove-ItemProperty 无法绑定空名称，必须走 .NET 且带写权限。
function Remove-RegistryDefault([string]$keySubPath) {
  try {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($keySubPath, $true)
    if (-not $key) { return $false }
    $existed = $key.GetValue('', $null) -ne $null
    if ($existed) { $key.DeleteValue('', $false) }
    $key.Close()
    return $existed
  } catch {
    return $false
  }
}

function Get-KeySubPath([string]$psPath) {
  if ($psPath.StartsWith('Microsoft.PowerShell.Core\Registry::')) {
    return $psPath.Substring('Microsoft.PowerShell.Core\Registry::'.Length)
  }
  return $psPath
}

function Test-CommandPointsToUs([string]$progId) {
  if (-not $progId) { return $false }
  $command = Get-RegistryDefault (Join-Path $ClassesRoot "$progId\shell\open\command")
  if (-not $command) { return $false }
  return $command.IndexOf($ExeName, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Test-CurrentNamespace([string]$progId) {
  if (-not $progId) { return $false }
  return $progId.StartsWith($CurrentPrefix, [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-LegacyOwnedProgId([string]$progId) {
  if (-not $progId) { return $false }
  foreach ($prefix in $LegacyPrefixes) {
    if ($progId.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      return (Test-CommandPointsToUs $progId)
    }
  }
  foreach ($generic in $LegacyGenericProgIds) {
    if ([string]::Equals($progId, $generic, [System.StringComparison]::OrdinalIgnoreCase)) {
      return (Test-CommandPointsToUs $progId)
    }
  }
  return $false
}

function Test-OwnedProgId([string]$progId) {
  if (-not $progId) { return $false }
  if (Test-CurrentNamespace $progId) { return $true }
  return (Test-LegacyOwnedProgId $progId)
}

$classKeys = @(Get-ChildItem -LiteralPath $ClassesRoot -ErrorAction SilentlyContinue)
$extensionKeys = @($classKeys | Where-Object { $_.PSChildName.StartsWith('.') })

# 1) 清 OpenWithProgids 里属于本应用的值。
#    必须放在删 ProgID 之前：历史通用名的归属要靠 ProgID 的 open command 判定。
foreach ($extensionKey in $extensionKeys) {
  $openWithPath = Join-Path $extensionKey.PSPath 'OpenWithProgids'
  $openWithKey = Get-Item -LiteralPath $openWithPath -ErrorAction SilentlyContinue
  if (-not $openWithKey) { continue }

  foreach ($valueName in @($openWithKey.GetValueNames())) {
    if (-not $valueName) { continue }
    # 维护模式保留当前命名空间的候选（这是产品功能），只清历史残留。
    $ours = if ($Uninstall) { Test-OwnedProgId $valueName } else { Test-LegacyOwnedProgId $valueName }
    if ($ours) {
      Remove-ItemProperty -LiteralPath $openWithPath -Name $valueName -ErrorAction SilentlyContinue
      $script:removedOpenWithValues += 1
    }
  }

  $remaining = @(Get-Item -LiteralPath $openWithPath -ErrorAction SilentlyContinue)
  if ($remaining.Count -gt 0) {
    $left = @($remaining[0].GetValueNames() | Where-Object { $_ })
    if ($left.Count -eq 0) { Remove-Item -LiteralPath $openWithPath -Force -ErrorAction SilentlyContinue }
  }
}

# 2) 还原被抢走的 .ext (默认) 值：删掉默认值后系统会回落到 HKLM / 原生行为。
#    必须在删 ProgID 之前：归属判定要么靠 open command，要么靠“键已不存在但名字是我们用过的”
#    这种残留情形。保留下来的类型如果仍指向将被删的旧 ProgID，默认值也必须清掉，
#    否则会得到一个指向不存在 ProgID 的悬空关联（双击直接报错）。
foreach ($extensionKey in $extensionKeys) {
  $extension = $extensionKey.PSChildName.Substring(1).ToLowerInvariant()
  $progId = Get-RegistryDefault $extensionKey.PSPath
  if (-not $progId) { continue }

  if (Test-CurrentNamespace $progId) {
    # 当前命名空间的默认值只可能来自安装器（md 家族 / yscene）：维护模式保留，卸载时清掉。
    if ((-not $Uninstall) -and ($KeepDefaultExtensions -contains $extension)) { continue }
  } else {
    $legacyName = $false
    foreach ($prefix in $LegacyPrefixes) {
      if ($progId.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { $legacyName = $true }
    }
    foreach ($generic in $LegacyGenericProgIds) {
      if ([string]::Equals($progId, $generic, [System.StringComparison]::OrdinalIgnoreCase)) { $legacyName = $true }
    }
    # 只有旧名字就够了（那必然是我们写过的）；当前名字则必须用 open command 证实归属。
    if (-not $legacyName) { continue }
    if ((Test-Path -LiteralPath (Join-Path $ClassesRoot $progId)) -and -not (Test-CommandPointsToUs $progId)) { continue }
  }

  $subPath = (Get-KeySubPath $extensionKey.PSPath) -replace '^HKEY_CURRENT_USER\\', ''
  if (Remove-RegistryDefault $subPath) { $script:removedDefaults += 1 }
}

# 3) 删除本应用写过的 ProgID 键（放在最后：前面的步骤要靠它判定归属）。
foreach ($classKey in $classKeys) {
  if ($classKey.PSChildName.StartsWith('.')) { continue }
  if ((-not $Uninstall) -and ($KeepMaintenanceProgIds -contains $classKey.PSChildName)) { continue }
  if (Test-OwnedProgId $classKey.PSChildName) {
    Remove-Item -LiteralPath $classKey.PSPath -Recurse -Force -ErrorAction SilentlyContinue
    $script:removedProgIds += 1
  }
}

$mode = if ($Uninstall) { 'uninstall' } else { 'maintenance' }
if ($Uninstall -and $ManifestPath -and (Test-Path -LiteralPath $ManifestPath)) {
  Remove-Item -LiteralPath $ManifestPath -Force -ErrorAction SilentlyContinue
}
Write-Output "file-associations cleanup: mode=$mode removedDefaults=$($script:removedDefaults) removedProgIds=$($script:removedProgIds) removedOpenWithValues=$($script:removedOpenWithValues)"
exit 0