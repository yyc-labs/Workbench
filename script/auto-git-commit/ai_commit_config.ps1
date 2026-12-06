# Auto Commit 配置解析（由 auto_commit.ps1 / ai_split_plan.ps1 dot-source 共用）。
#
# 取值优先级（逐字段）：
#   1. 显式参数（-ApiBaseUrl / -ApiKey / -Model / -Channel / -Agent / -AgentModel / -MaxBullets）
#   2. App「Auto Commit」配置：%APPDATA%\Workbench|workbench\project-launcher-config.json 的 aiCommit 段
#   3. 环境变量 AI_COMMIT_*（保留旧的 CI / 手动用法）
#
# App 写盘时 API Key 不明文保存：这里是 secret-vault.ts 的同口径解密
# （"v1:" + base64(iv|tag|ciphertext)，AES-256-GCM，key = SHA256('yyc.workbench.secret-vault.v1|MachineGuid')）。
# 换机器 / 换用户解不开属预期，会提示回 App 重新填写；脚本自身不向磁盘写任何密钥。

$script:AiCommitConfigFileName = 'project-launcher-config.json'
$script:AiCommitVaultSalt = 'yyc.workbench.secret-vault.v1'
$script:AiCommitAgentPromptPlaceholder = '{prompt}'

function Get-AiCommitJsonProperty($Object, [string]$Name) {
  if (-not $Object) { return $null }
  $property = $Object.PSObject.Properties[$Name]
  if ($property) { return $property.Value }
  return $null
}

function Get-AiCommitAppDataDirs {
  $dirs = @()
  if ($env:APPDATA) {
    $dirs += (Join-Path $env:APPDATA 'Workbench')
    $dirs += (Join-Path $env:APPDATA 'workbench')
  }
  return @($dirs)
}

function Resolve-AiCommitConfigPath([string]$ExplicitPath) {
  $explicit = ''
  if ($ExplicitPath) { $explicit = $ExplicitPath.Trim() }
  elseif ($env:AI_COMMIT_APP_CONFIG) { $explicit = $env:AI_COMMIT_APP_CONFIG.Trim() }
  if ($explicit) {
    if (-not (Test-Path -LiteralPath $explicit)) {
      throw ('Auto Commit config file not found: ' + $explicit)
    }
    return (Resolve-Path -LiteralPath $explicit).Path
  }

  $candidates = @()
  foreach ($dir in (Get-AiCommitAppDataDirs)) {
    $path = Join-Path $dir $script:AiCommitConfigFileName
    if (Test-Path -LiteralPath $path) {
      $candidates += (Get-Item -LiteralPath $path)
    }
  }
  if ($candidates.Count -eq 0) { return $null }
  return ($candidates | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}

function Read-AiCommitAppConfig([string]$ConfigPath) {
  if (-not $ConfigPath) { return $null }
  try {
    $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
    if (-not $raw) { return $null }
    $root = $raw | ConvertFrom-Json
  } catch {
    return $null
  }
  $ai = Get-AiCommitJsonProperty $root 'aiCommit'
  if (-not $ai) { return $null }
  return @{
    Root = $root
    Ai = $ai
    Path = $ConfigPath
  }
}

function Get-AiCommitConfigProfile($Ai) {
  $profiles = @($Ai.profiles | Where-Object { $_ -and (Get-AiCommitJsonProperty $_ 'id') })
  if ($profiles.Count -eq 0) { return $null }
  $activeProfileId = [string](Get-AiCommitJsonProperty $Ai 'activeProfileId')
  if ($activeProfileId) {
    $matched = $profiles | Where-Object { [string](Get-AiCommitJsonProperty $_ 'id') -eq $activeProfileId } | Select-Object -First 1
    if ($matched) { return $matched }
  }
  return $profiles[0]
}

function Get-AiCommitMachineIdentity {
  if ($script:AiCommitMachineIdentity) { return $script:AiCommitMachineIdentity }

  $platform = 'linux'
  if ($env:OS -eq 'Windows_NT' -or $IsWindows) { $platform = 'win32' }
  elseif ($IsMacOS) { $platform = 'darwin' }

  $identity = ''
  if ($platform -eq 'win32') {
    try {
      $output = & reg query 'HKLM\SOFTWARE\Microsoft\Cryptography' /v MachineGuid 2>$null
      $matched = [regex]::Match(($output -join "`n"), 'MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)')
      if ($matched.Success) { $identity = $matched.Groups[1].Value.Trim() }
    } catch { }
  } elseif ($platform -eq 'linux') {
    try {
      $machineId = Get-Content -LiteralPath '/etc/machine-id' -ErrorAction Stop | Select-Object -First 1
      if ($machineId) { $identity = ([string]$machineId).Trim() }
    } catch { }
  }

  if (-not $identity) {
    $userName = [System.Environment]::UserName
    $identity = $platform + '|' + [System.Environment]::MachineName + '|' + $userName
  }

  $script:AiCommitMachineIdentity = $identity
  return $identity
}

function ConvertFrom-AiCommitVaultCipher([string]$CipherText) {
  $text = ''
  if ($CipherText) { $text = $CipherText.Trim() }
  if (-not $text) { return '' }
  # 旧版配置里可能残留明文 Key（App 也兼容读取）。
  if (-not $text.StartsWith('v1:')) { return $text }

  try {
    $null = [System.Security.Cryptography.AesGcm]
  } catch {
    throw 'Reading the encrypted API key from the App config requires PowerShell 7 (pwsh). Pass -ApiKey to override.'
  }

  $raw = [Convert]::FromBase64String($text.Substring(3))
  if ($raw.Length -le 28) { throw 'Auto Commit API key ciphertext is truncated.' }

  $sha = $null
  $keyBytes = $null
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $keyBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($script:AiCommitVaultSalt + '|' + (Get-AiCommitMachineIdentity)))
  } finally {
    if ($sha) { $sha.Dispose() }
  }

  $iv = New-Object byte[] 12
  [Array]::Copy($raw, 0, $iv, 0, 12)
  $tag = New-Object byte[] 16
  [Array]::Copy($raw, 12, $tag, 0, 16)
  $payload = New-Object byte[] ($raw.Length - 28)
  [Array]::Copy($raw, 28, $payload, 0, $payload.Length)
  $plain = New-Object byte[] $payload.Length

  $aes = $null
  try {
    $aes = [System.Security.Cryptography.AesGcm]::new($keyBytes)
    $aes.Decrypt($iv, $payload, $tag, $plain)
  } catch {
    throw 'Unable to decrypt the API key saved by the App (machine/user changed). Re-enter it in App settings.'
  } finally {
    if ($aes) { $aes.Dispose() }
  }

  return [System.Text.Encoding]::UTF8.GetString($plain)
}

function Get-AiCommitAppSecret($AppConfig, $Profile) {
  if (-not $AppConfig) { return '' }
  $vault = Get-AiCommitJsonProperty $AppConfig.Root 'secretVault'

  $cipher = ''
  if ($Profile) {
    $profileId = [string](Get-AiCommitJsonProperty $Profile 'id')
    if ($profileId) {
      $cipher = [string](Get-AiCommitJsonProperty $vault ('aiCommit.profile.' + $profileId + '.apiKey'))
    }
  }
  if (-not $cipher) { $cipher = [string](Get-AiCommitJsonProperty $vault 'aiCommit.apiKey') }
  if (-not $cipher -and $Profile) { $cipher = [string](Get-AiCommitJsonProperty $Profile 'apiKey') }
  if (-not $cipher) { $cipher = [string](Get-AiCommitJsonProperty $AppConfig.Ai 'apiKey') }

  return (ConvertFrom-AiCommitVaultCipher $cipher)
}

function Get-AiCommitEnvMaxBullets {
  $envValue = ''
  if ($env:AI_COMMIT_MAX_BULLETS) { $envValue = ([string]$env:AI_COMMIT_MAX_BULLETS).Trim() }
  if ($envValue -and $envValue -match '^\d+$') {
    $parsed = [int]$envValue
    if ($parsed -ge 1) { return $parsed }
  }
  return 0
}

# 汇总本次运行真正生效的通道与凭据。
# 返回 Source/Channel/ApiBaseUrl/ApiKey/Model/Agent/AgentModel/MaxBullets/ConfigPath/ProfileName。
function Resolve-AiCommitSettings {
  param(
    [string]$ExplicitConfigPath = '',
    [string]$ApiBaseUrl = '',
    [string]$ApiKey = '',
    [string]$Model = '',
    [string]$Channel = '',
    [string]$Agent = '',
    [string]$AgentModel = '',
    [int]$MaxBullets = 0,
    [scriptblock]$Log = $null
  )

  $configPath = Resolve-AiCommitConfigPath $ExplicitConfigPath
  $appConfig = Read-AiCommitAppConfig $configPath
  $ai = if ($appConfig) { $appConfig.Ai } else { $null }

  if ($ai) {
    $enabled = Get-AiCommitJsonProperty $ai 'enabled'
    if ($null -ne $enabled -and -not [bool]$enabled) {
      if ($Log) { & $Log 'App Auto Commit is disabled; falling back to explicit/env values.' }
      $ai = $null
      $appConfig = $null
    }
  }

  $profile = if ($ai) { Get-AiCommitConfigProfile $ai } else { $null }
  $sourceParts = @()

  $effectiveChannel = ''
  if ($Channel) { $effectiveChannel = $Channel.Trim().ToLowerInvariant() }
  elseif ($ai) { $effectiveChannel = ([string](Get-AiCommitJsonProperty $ai 'channel')).Trim().ToLowerInvariant() }
  elseif ($env:AI_COMMIT_CHANNEL) { $effectiveChannel = ([string]$env:AI_COMMIT_CHANNEL).Trim().ToLowerInvariant() }
  if ($effectiveChannel -ne 'agent') { $effectiveChannel = 'script' }

  $effectiveBaseUrl = ''
  if ($ApiBaseUrl) { $effectiveBaseUrl = $ApiBaseUrl.Trim(); $sourceParts += 'params' }
  elseif ($profile) { $effectiveBaseUrl = ([string](Get-AiCommitJsonProperty $profile 'apiBaseUrl')).Trim(); if ($effectiveBaseUrl) { $sourceParts += 'app' } }
  if (-not $effectiveBaseUrl -and $ai) { $effectiveBaseUrl = ([string](Get-AiCommitJsonProperty $ai 'apiBaseUrl')).Trim() }
  if (-not $effectiveBaseUrl -and $env:AI_COMMIT_API_BASE_URL) { $effectiveBaseUrl = ([string]$env:AI_COMMIT_API_BASE_URL).Trim(); $sourceParts += 'env' }
  if (-not $effectiveBaseUrl) { $effectiveBaseUrl = 'https://api.openai.com/v1' }

  $effectiveModel = ''
  if ($Model) { $effectiveModel = $Model.Trim() }
  elseif ($profile -and (Get-AiCommitJsonProperty $profile 'model')) { $effectiveModel = ([string](Get-AiCommitJsonProperty $profile 'model')).Trim() }
  elseif ($ai -and (Get-AiCommitJsonProperty $ai 'model')) { $effectiveModel = ([string](Get-AiCommitJsonProperty $ai 'model')).Trim() }
  elseif ($env:AI_COMMIT_MODEL) { $effectiveModel = ([string]$env:AI_COMMIT_MODEL).Trim() }
  if (-not $effectiveModel) { $effectiveModel = 'gpt-4o-mini' }

  $effectiveApiKey = ''
  if ($ApiKey) { $effectiveApiKey = $ApiKey.Trim() }
  elseif ($effectiveChannel -eq 'script' -and $appConfig) { $effectiveApiKey = Get-AiCommitAppSecret $appConfig $profile }
  if (-not $effectiveApiKey -and $env:AI_COMMIT_API_KEY) { $effectiveApiKey = ([string]$env:AI_COMMIT_API_KEY).Trim() }

  $effectiveAgent = ''
  if ($Agent) { $effectiveAgent = $Agent.Trim() }
  elseif ($ai) { $effectiveAgent = ([string](Get-AiCommitJsonProperty $ai 'agent')).Trim() }
  elseif ($env:AI_COMMIT_AGENT) { $effectiveAgent = ([string]$env:AI_COMMIT_AGENT).Trim() }

  $effectiveAgentModel = ''
  if ($AgentModel) { $effectiveAgentModel = $AgentModel.Trim() }
  elseif ($ai) { $effectiveAgentModel = ([string](Get-AiCommitJsonProperty $ai 'agentModel')).Trim() }
  elseif ($env:AI_COMMIT_AGENT_MODEL) { $effectiveAgentModel = ([string]$env:AI_COMMIT_AGENT_MODEL).Trim() }

  $effectiveMaxBullets = 0
  if ($MaxBullets -ge 1) { $effectiveMaxBullets = $MaxBullets }
  elseif ($ai -and (Get-AiCommitJsonProperty $ai 'maxBullets')) { $effectiveMaxBullets = [int](Get-AiCommitJsonProperty $ai 'maxBullets') }
  if ($effectiveMaxBullets -lt 1) { $effectiveMaxBullets = Get-AiCommitEnvMaxBullets }
  if ($effectiveMaxBullets -lt 1) { $effectiveMaxBullets = 8 }
  if ($effectiveMaxBullets -gt 20) { $effectiveMaxBullets = 20 }

  $source = if ($sourceParts.Count -gt 0) { ($sourceParts | Select-Object -Unique) -join '+' } else { 'default' }
  if ($appConfig -and $source -eq 'default') { $source = 'app' }

  return @{
    Source = $source
    Channel = $effectiveChannel
    ApiBaseUrl = $effectiveBaseUrl
    ApiKey = $effectiveApiKey
    Model = $effectiveModel
    Agent = $effectiveAgent
    AgentModel = $effectiveAgentModel
    MaxBullets = $effectiveMaxBullets
    ConfigPath = if ($appConfig) { $appConfig.Path } else { '' }
    ProfileName = if ($profile) { [string](Get-AiCommitJsonProperty $profile 'name') } else { '' }
  }
}

# 内置 agent 的无头（一次性、非交互）调用模板：把 CLI 当推理 API，只给提示词、只取 stdout。
# claude 系与 codex 用 stdin 传提示词：Windows 下 .cmd 垫片承载多行 argv 会被截断。
# 未列出的自定义命令按「prompt 尾参」直传，由用户自己保证是无头可执行形状。
function Get-AiCommitAgentLaunchTemplate([string]$Agent) {
  $key = ''
  if ($Agent) { $key = $Agent.Trim().ToLowerInvariant() }

  $templates = @{
    'claude' = @{ Binary = 'claude'; Args = @('-p'); UseStdin = $true }
    'codebuddy' = @{ Binary = 'codebuddy'; Args = @('-p'); UseStdin = $true }
    'codex' = @{ Binary = 'codex'; Args = @('exec'); UseStdin = $true }
    'qodercli' = @{ Binary = 'qodercli'; Args = @('-p'); UseStdin = $true }
    'qodercli-cn' = @{ Binary = 'qodercli-cn'; Args = @('-p'); UseStdin = $true }
    'grok' = @{ Binary = 'grok'; Args = @('-p', $script:AiCommitAgentPromptPlaceholder); UseStdin = $false }
    'opencode' = @{ Binary = 'opencode'; Args = @('run', $script:AiCommitAgentPromptPlaceholder); UseStdin = $false }
  }

  if ($templates.ContainsKey($key)) { return $templates[$key] }
  foreach ($template in $templates.Values) {
    if ($template.Binary -eq $key) { return $template }
  }
  return @{ Binary = $Agent.Trim(); Args = @($script:AiCommitAgentPromptPlaceholder); UseStdin = $false }
}

function ConvertTo-AiCommitBashArg([string]$Value) {
  return "'" + $Value.Replace("'", "'\''") + "'"
}

function ConvertTo-AiCommitWindowsArgument([string]$Value) {
  if ($Value -eq '') { return '""' }
  if ($Value -notmatch '[\s"]') { return $Value }

  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  $backslashes = 0
  foreach ($char in $Value.ToCharArray()) {
    if ($char -eq [char]'\') {
      $backslashes += 1
      continue
    }
    if ($char -eq [char]'"') {
      [void]$builder.Append(('\' * ($backslashes * 2 + 1)))
      [void]$builder.Append('"')
      $backslashes = 0
      continue
    }
    if ($backslashes -gt 0) {
      [void]$builder.Append(('\' * $backslashes))
      $backslashes = 0
    }
    [void]$builder.Append($char)
  }
  if ($backslashes -gt 0) {
    [void]$builder.Append(('\' * ($backslashes * 2)))
  }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function Invoke-AiCommitNativeProcess {
  param(
    [string]$FileName,
    [string[]]$Arguments,
    [string]$StdinText = $null,
    [int]$TimeoutSec = 600
  )

  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $FileName
  $startInfo.UseShellExecute = $false
  $startInfo.RedirectStandardInput = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.CreateNoWindow = $true
  try { $startInfo.StandardInputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
  $startInfo.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $startInfo.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $startInfo.WorkingDirectory = (Get-Location).Path

  $argumentList = $null
  try { $argumentList = $startInfo.ArgumentList } catch { }
  if ($null -ne $argumentList) {
    foreach ($argument in $Arguments) { [void]$argumentList.Add([string]$argument) }
  } else {
    $startInfo.Arguments = (($Arguments | ForEach-Object { ConvertTo-AiCommitWindowsArgument ([string]$_) }) -join ' ')
  }

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  try {
    $started = $process.Start()
  } catch {
    throw ('Failed to start ' + $FileName + ': ' + $_.Exception.Message)
  }
  if (-not $started) { throw ('Failed to start ' + $FileName) }

  # 有提示词就写入 stdin 再关流；没有就立即 EOF，避免 CLI 等待管道输入。
  try {
    if ($null -ne $StdinText) { $process.StandardInput.Write($StdinText) }
  } catch { }
  try { $process.StandardInput.Close() } catch { }

  # 先异步接住两路输出再等退出：同步 ReadToEnd 会卡到进程结束，超时就永远轮不到。
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  $exited = $process.WaitForExit($TimeoutSec * 1000)
  if (-not $exited) {
    try { $process.Kill($true) } catch { try { $process.Kill() } catch { } }
  }
  $stdout = $stdoutTask.GetAwaiter().GetResult()
  $stderr = $stderrTask.GetAwaiter().GetResult()
  $process.WaitForExit()

  return @{
    ExitCode = $process.ExitCode
    Stdout = $stdout
    Stderr = $stderr
    TimedOut = (-not $exited)
  }
}

# Windows 上 npm 安装的 CLI 多为 .cmd 垫片，CreateProcess 不能直接跑无扩展名的 Unix 壳脚本，
# 因此优先取 where.exe 结果里真正的可执行扩展名（与 App 的 resolveHostExecutable 同思路）。
function Resolve-AiCommitHostExecutable([string]$Command) {
  if ($env:OS -ne 'Windows_NT') { return $Command }
  if ($Command -match '[\\/]') { return $Command }

  foreach ($suffix in @('', '.cmd', '.exe', '.bat')) {
    $candidate = $Command + $suffix
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }

  try {
    $lines = @(& where.exe $Command 2>$null)
    $preferred = $lines | Where-Object { $_ -match '\.(exe|cmd|bat)$' } | Select-Object -First 1
    if ($preferred) { return ([string]$preferred).Trim() }
    $first = $lines | Select-Object -First 1
    if ($first) { return ([string]$first).Trim() }
  } catch { }
  return $Command
}

function Get-AiCommitWslRepoContext {
  $cwd = (Get-Location).Path
  $matched = [regex]::Match($cwd, '^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(\\(.*))?$')
  if (-not $matched.Success) { return $null }

  $distro = $matched.Groups[1].Value
  $rest = ''
  if ($matched.Groups[3].Success) { $rest = $matched.Groups[3].Value }
  $repoPath = '/' + ($rest -replace '\\', '/')
  return @{ Distro = $distro; RepoPath = $repoPath }
}

# 本地 Agent 通道：按内置无头模板一次性调用已安装的 CLI（不进入交互），只取 stdout 文本。
# 仓库位于 WSL（\\wsl.localhost\...）时在对应发行版内执行，与 App 行为一致。
function Invoke-AiCommitAgentGeneration {
  param(
    [string]$Agent,
    [string]$AgentModel,
    [string]$Prompt,
    [int]$TimeoutSec = 600
  )

  if (-not $Agent) {
    throw 'Local agent channel is selected but no agent is configured (App -> Auto Commit -> generation channel).'
  }

  $template = Get-AiCommitAgentLaunchTemplate $Agent
  $argv = New-Object System.Collections.Generic.List[string]
  if ($AgentModel) {
    $argv.Add('--model')
    $argv.Add($AgentModel)
  }
  $stdinText = $null
  if ($template.UseStdin) { $stdinText = $Prompt }
  foreach ($argument in $template.Args) {
    if ($argument -eq $script:AiCommitAgentPromptPlaceholder) {
      if (-not $template.UseStdin) { $argv.Add($Prompt) }
    } else {
      $argv.Add([string]$argument)
    }
  }

  $wsl = Get-AiCommitWslRepoContext
  if ($wsl) {
    $inner = 'cd ' + (ConvertTo-AiCommitBashArg $wsl.RepoPath) + ' && exec ' + (ConvertTo-AiCommitBashArg $template.Binary)
    foreach ($argument in $argv) { $inner = $inner + ' ' + (ConvertTo-AiCommitBashArg $argument) }
    return Invoke-AiCommitNativeProcess -FileName 'wsl.exe' -Arguments @('-d', $wsl.Distro, '--', 'bash', '-lc', $inner) -StdinText $stdinText -TimeoutSec $TimeoutSec
  }

  return Invoke-AiCommitNativeProcess -FileName (Resolve-AiCommitHostExecutable $template.Binary) -Arguments $argv.ToArray() -StdinText $stdinText -TimeoutSec $TimeoutSec
}

# 从 Agent 输出里拿可解析文本：优先整段；失败时保留原文交由调用方判断。
function Get-AiCommitAgentContent($AgentResult) {
  $stdout = ''
  if ($AgentResult -and $AgentResult.Stdout) { $stdout = ([string]$AgentResult.Stdout).Trim() }
  return $stdout
}

