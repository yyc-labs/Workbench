#!/usr/bin/env pwsh
[CmdletBinding()]
param(
  [ValidateSet('fix', 'feat', 'style', 'chore', 'refactor', 'docs', 'debug')]
  [string]$Type = '',
  [string]$Subject = '',
  [string[]]$Bullet = @(),
  [switch]$All,
  [switch]$IncludeUntracked,
  [switch]$DryRun,
  [switch]$Split,
  [switch]$SplitDryRun,
  [ValidateRange(1, 12)]
  [int]$SplitMaxBatches = 4,
  [switch]$UseAi,
  [string]$ApiBaseUrl = '',
  [string]$ApiKey = '',
  [string]$Model = '',
  [string]$AppConfig = '',
  [string]$Channel = '',
  [string]$Agent = '',
  [string]$AgentModel = '',
  [ValidateRange(0, 20)]
  [int]$MaxBullets = 0
)

$ErrorActionPreference = 'Stop'

# Force UTF-8 for host output and native process interaction.
try {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch { }
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'
$env:PYTHONIOENCODING = 'utf-8'
$env:LANG = 'C.UTF-8'
$env:LC_ALL = 'C.UTF-8'
$env:GIT_PAGER = 'cat'
$env:GIT_CONFIG_PARAMETERS = "'i18n.commitEncoding=utf-8' 'i18n.logOutputEncoding=utf-8' 'core.quotepath=false'"

# App「Auto Commit」配置（模型 profile / 本地 Agent 通道）与同口径的密钥解密。
. (Join-Path $PSScriptRoot 'ai_commit_config.ps1')

function Write-Step([string]$Message) {
  Write-Host ("[auto-commit] " + $Message)
}

function Write-Ai([string]$Message) {
  Write-Host ("[ai] " + $Message)
}

function Normalize-String([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) { return '' }
  return $Value.Trim()
}

function Get-AiApiRoot([string]$Value) {
  $raw = Normalize-String $Value
  if (-not $raw) { $raw = Normalize-String $env:AI_COMMIT_API_BASE_URL }
  if (-not $raw) { $raw = 'https://api.openai.com/v1' }

  $trimmed = $raw.TrimEnd('/')
  $lower = $trimmed.ToLowerInvariant()
  if ($lower.EndsWith('/chat/completions')) {
    return $trimmed.Substring(0, $trimmed.Length - '/chat/completions'.Length)
  }
  if ($lower.EndsWith('/responses')) {
    return $trimmed.Substring(0, $trimmed.Length - '/responses'.Length)
  }
  if ($lower.EndsWith('/v1')) {
    return $trimmed
  }
  return ($trimmed + '/v1')
}

function Get-AiConfiguredEndpointKind([string]$Value) {
  $raw = Normalize-String $Value
  if (-not $raw) { $raw = Normalize-String $env:AI_COMMIT_API_BASE_URL }
  $trimmed = $raw.TrimEnd('/')
  if (-not $trimmed) { return '' }

  $lower = $trimmed.ToLowerInvariant()
  if ($lower.EndsWith('/chat/completions')) { return 'chat' }
  if ($lower.EndsWith('/responses')) { return 'responses' }
  return ''
}

function Resolve-AiEndpoint([string]$Value, [string]$Kind) {
  $resolvedKind = if ((Normalize-String $Kind).ToLowerInvariant() -eq 'responses') { 'responses' } else { 'chat' }
  $root = Get-AiApiRoot $Value
  $suffix = if ($resolvedKind -eq 'responses') { '/responses' } else { '/chat/completions' }

  return [ordered]@{
    Kind = $resolvedKind
    Url = ($root.TrimEnd('/') + $suffix)
    Root = $root
  }
}

function Resolve-MaxBullets([int]$CliValue) {
  if ($CliValue -ge 1) { return $CliValue }
  $envValue = Normalize-String $env:AI_COMMIT_MAX_BULLETS
  if ($envValue -and $envValue -match '^\d+$') {
    $parsed = [int]$envValue
    if ($parsed -ge 1 -and $parsed -le 20) { return $parsed }
  }
  return 8
}

function Test-Gpt5LikeModel([string]$Value) {
  $clean = (Normalize-String $Value).ToLowerInvariant()
  if (-not $clean) { return $false }
  return $clean -match '^gpt-5([.-]|$)'
}

function Limit-Text([string]$Value, [int]$MaxLength) {
  $text = Normalize-String $Value
  if (-not $text) { return '' }
  if ($text.Length -le $MaxLength) { return $text }
  return ($text.Substring(0, $MaxLength) + '...')
}

function Get-ExceptionStatusCode([System.Exception]$Exception) {
  if (-not $Exception) { return 0 }
  try {
    if ($Exception.Response -and $Exception.Response.StatusCode) {
      return [int]$Exception.Response.StatusCode
    }
  } catch { }
  return 0
}

function Get-ObjectPropertyString([object]$Value, [string[]]$Names) {
  if (-not $Value -or -not $Names) { return '' }
  foreach ($name in $Names) {
    if (-not $name) { continue }
    try {
      $prop = $Value.PSObject.Properties[$name]
      if (-not $prop) { continue }
      $text = Normalize-String ([string]$prop.Value)
      if ($text) { return $text }
    } catch { }
  }
  return ''
}

function Get-ErrorRecordDetails([object]$ErrorRecord) {
  if (-not $ErrorRecord) { return '' }

  $candidates = @(
    (Get-ObjectPropertyString -Value $ErrorRecord -Names @('ErrorDetails')),
    (Get-ObjectPropertyString -Value $ErrorRecord.ErrorDetails -Names @('Message')),
    (Get-ObjectPropertyString -Value $ErrorRecord -Names @('Message'))
  )
  foreach ($item in $candidates) {
    $text = Normalize-String $item
    if ($text) { return $text }
  }
  return ''
}

function Get-ExceptionResponseBody([System.Exception]$Exception) {
  if (-not $Exception) { return '' }

  $directFields = @(
    (Get-ObjectPropertyString -Value $Exception -Names @('ResponseBody', 'ResponseContent', 'Content', 'Body'))
  )
  foreach ($item in $directFields) {
    $text = Normalize-String $item
    if ($text) { return $text }
  }

  try {
    if ($Exception.Response -and $Exception.Response.Content) {
      $text = $Exception.Response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      if ($text) { return [string]$text }
    }
  } catch { }

  try {
    if ($Exception.Response) {
      $stream = $Exception.Response.GetResponseStream()
      if ($stream) {
        try {
          $reader = New-Object System.IO.StreamReader($stream)
          return [string]$reader.ReadToEnd()
        } finally {
          if ($reader) { $reader.Dispose() }
          $stream.Dispose()
        }
      }
    }
  } catch { }

  $inner = $Exception.InnerException
  if ($inner -and ($inner -ne $Exception)) {
    $innerBody = Get-ExceptionResponseBody $inner
    if ($innerBody) { return $innerBody }
  }

  return ''
}

function Get-ExceptionMessages([System.Exception]$Exception) {
  $messages = New-Object System.Collections.Generic.List[string]
  $current = $Exception
  $depth = 0
  while ($current -and $depth -lt 8) {
    $text = Normalize-String ([string]$current.Message)
    if ($text) { $null = $messages.Add($text) }
    $current = $current.InnerException
    $depth += 1
  }
  return @($messages.ToArray())
}

function Get-AiErrorSummary([string]$ResponseBody, [string]$FallbackMessage) {
  $body = Normalize-String $ResponseBody
  if ($body) {
    try {
      $parsed = $body | ConvertFrom-Json
      if ($parsed -and $parsed.error) {
        $parts = @()
        $message = Normalize-String ([string]$parsed.error.message)
        $code = Normalize-String ([string]$parsed.error.code)
        $param = Normalize-String ([string]$parsed.error.param)
        $type = Normalize-String ([string]$parsed.error.type)
        if ($message) { $parts += $message }
        if ($code) { $parts += ('code=' + $code) }
        if ($param) { $parts += ('param=' + $param) }
        if ($type) { $parts += ('type=' + $type) }
        if ($parts.Count -gt 0) { return ($parts -join '; ') }
      }
    } catch { }
    return Limit-Text $body 800
  }
  return Limit-Text $FallbackMessage 400
}

function Format-AiFailure([object]$Failure) {
  if (-not $Failure) { return 'AI request failed.' }

  $parts = @()
  $attemptName = Normalize-String ([string]$Failure.AttemptName)
  if ($attemptName) { $parts += ('attempt=' + $attemptName) }

  $statusCode = 0
  try { $statusCode = [int]$Failure.StatusCode } catch { }
  if ($statusCode -gt 0) { $parts += ('status=' + [string]$statusCode) }

  $summary = Normalize-String ([string]$Failure.Summary)
  if ($summary) {
    $parts += $summary
  } else {
    $exceptionMessage = Normalize-String ([string]$Failure.ExceptionMessage)
    if ($exceptionMessage) { $parts += $exceptionMessage }
  }

  if ($parts.Count -eq 0) { return 'AI request failed.' }
  return ($parts -join '; ')
}

function Should-TryAiFallback([object]$Failure) {
  if (-not $Failure) { return $false }

  $statusCode = 0
  try { $statusCode = [int]$Failure.StatusCode } catch { }
  if (@(400, 404, 405, 415, 422) -contains $statusCode) { return $true }

  $diagnostic = ((Normalize-String ([string]$Failure.Summary)) + ' ' + (Normalize-String ([string]$Failure.ExceptionMessage))).ToLowerInvariant()
  if (-not $diagnostic) { return $false }
  return $diagnostic -match 'unsupported|not\s*found|unknown model|invalid.*model|chat/completions|responses|temperature|developer|system'
}

function Resolve-CommitTypeFromFiles([string[]]$Files) {
  if ($Files -match '(^|/|\\)(docs|README|CHANGELOG)' -or $Files -match '\.md$') { return 'docs' }
  if ($Files -match '(^|/|\\)(src/core/renderer/)' -or $Files -match '\.(css|scss|less)$') { return 'style' }
  if ($Files -match '(^|/|\\)(package\.json|package-lock\.json|build/|script/|\.github/)') { return 'chore' }
  return 'fix'
}

function Is-ValidCommitType([string]$Value) {
  $clean = (Normalize-String $Value).ToLower()
  return @('fix', 'feat', 'style', 'chore', 'refactor', 'docs', 'debug') -contains $clean
}

function Contains-Cjk([string]$Text) {
  if (-not $Text) { return $false }
  return [regex]::IsMatch($Text, '[\u4E00-\u9FFF]')
}

function New-StringFromCodePoints([int[]]$CodePoints) {
  return -join ($CodePoints | ForEach-Object { [char]$_ })
}

function Get-DefaultChineseSubject([int]$FileCount) {
  $prefix = New-StringFromCodePoints -CodePoints @(0x66F4, 0x65B0, 0x4EE3, 0x7801, 0x6539, 0x52A8)
  return ($prefix + ' (' + [string]$FileCount + ' files)')
}

function Normalize-CommitBullets([object[]]$Items, [int]$Limit) {
  $result = @()
  foreach ($item in $Items) {
    $text = Normalize-String ([string]$item)
    if (-not $text) { continue }
    $text = $text -replace '^[\-\*]\s+', ''
    if (-not $text) { continue }
    $result += $text
    if ($result.Count -ge $Limit) { break }
  }
  return @($result)
}

function Get-AiResponseLines([string]$Text) {
  $lines = @()
  foreach ($rawLine in ([string]$Text -replace "`r", '').Split("`n")) {
    $line = $rawLine.Trim()
    if (-not $line) { continue }
    if ($line -match '^```') { continue }
    $lines += $line
  }
  return @($lines)
}

# AI 非 JSON 输出时的宽松兜底：只认 conventional 标题或 `commit message:` 标记后的首行，
# 避免把客套话当标题直接提交；拿不到就返回空串，交给人工审阅。
function Get-SubjectFromAiText([string]$Text) {
  $lines = @(Get-AiResponseLines $Text)

  foreach ($line in $lines) {
    $inline = [regex]::Match($line, '^(?:commit message|提交信息)\s*[:：]\s*(\S.*)$', 'IgnoreCase')
    if ($inline.Success) {
      $value = $inline.Groups[1].Value.Trim('`', '*', ' ', '"', "'")
      if ($value) { return $value }
    }
  }

  foreach ($line in $lines) {
    $clean = $line.Trim('`', '*', ' ', '"', "'")
    if ($clean -match '^[a-zA-Z][a-zA-Z0-9/_.-]*(\s*\([^)]*\))?!?\s*[:：]\s*\S') { return $clean }
  }

  for ($i = 0; $i -lt $lines.Count; $i++) {
    $head = $lines[$i].Trim('`', '*', ' ', '"', "'")
    if ($head -notmatch '^(commit message|提交信息)\s*[:：]\s*$') { continue }
    for ($j = $i + 1; $j -lt $lines.Count; $j++) {
      $next = $lines[$j].Trim('`', '*', ' ', '"', "'")
      if (-not $next) { continue }
      if ($next.StartsWith('- ')) { continue }
      if ($next.StartsWith('{') -or $next.StartsWith('[')) { continue }
      return $next
    }
  }

  return ''
}

function Get-BulletsFromAiText([string]$Text) {
  $items = @()
  foreach ($line in @(Get-AiResponseLines $Text)) {
    $matched = [regex]::Match($line, '^[\-\*]\s+(\S.*)$')
    if (-not $matched.Success) { continue }
    $content = $matched.Groups[1].Value.Trim()
    if (-not $content) { continue }
    $items += $content
  }
  return @($items)
}

function Test-GenericSubject([string]$Text) {
  $clean = Normalize-String $Text
  if (-not $clean) { return $true }

  $subjects = @(
    (New-StringFromCodePoints -CodePoints @(0x66F4, 0x65B0, 0x4EE3, 0x7801, 0x6539, 0x52A8)),
    (New-StringFromCodePoints -CodePoints @(0x81EA, 0x52A8, 0x63D0, 0x4EA4, 0x5F53, 0x524D, 0x6539, 0x52A8)),
    (New-StringFromCodePoints -CodePoints @(0x63D0, 0x4EA4, 0x5F53, 0x524D, 0x6539, 0x52A8)),
    (New-StringFromCodePoints -CodePoints @(0x66F4, 0x65B0, 0x6587, 0x4EF6, 0x53D8, 0x66F4)),
    (New-StringFromCodePoints -CodePoints @(0x66F4, 0x65B0, 0x9879, 0x76EE, 0x6587, 0x4EF6))
  )

  $wideOpen = [regex]::Escape([string][char]0xFF08)
  $wideClose = [regex]::Escape([string][char]0xFF09)
  $countSuffix = '(?:\s*\(\d+\s*files\)|\s*' + $wideOpen + '\d+\s*files' + $wideClose + ')?'
  foreach ($subject in $subjects) {
    $pattern = '^' + [regex]::Escape($subject) + $countSuffix + '$'
    if ($clean -match $pattern) { return $true }
  }
  return $false
}

function Get-SubjectFromBullets([string[]]$Items) {
  foreach ($item in $Items) {
    $text = Normalize-String $item
    if (-not $text) { continue }
    if (-not (Contains-Cjk $text)) { continue }

    $text = $text -replace '^[\-\*]\s*', ''
    $text = $text -replace '[。；;,.，、\s]+$', ''
    if ($text.Length -gt 40) {
      $text = $text.Substring(0, 40)
    }
    return $text
  }
  return ''
}

function Resolve-TempDir() {
  $candidates = @(
    (Normalize-String $env:TEMP),
    (Normalize-String $env:TMPDIR),
    (Normalize-String $env:TMP),
    (Normalize-String ([System.IO.Path]::GetTempPath()))
  )
  foreach ($item in $candidates) {
    if (-not $item) { continue }
    try {
      if (-not (Test-Path $item)) {
        New-Item -ItemType Directory -Force -Path $item | Out-Null
      }
      if (Test-Path $item) { return $item }
    } catch { }
  }
  return '.'
}

function New-TempUtf8FilePath() {
  $name = 'ai-commit-msg-' + [Guid]::NewGuid().ToString('N') + '.txt'
  return Join-Path (Resolve-TempDir) $name
}

function Write-Utf8NoBomFile([string]$Path, [string]$Content) {
  $enc = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $enc)
}

function Get-LimitedGitDiffPreview([int]$MaxChars, [int]$MaxLines = 400) {
  $safeMaxChars = [Math]::Max(1, $MaxChars)
  $safeMaxLines = [Math]::Max(1, $MaxLines)
  $builder = New-Object System.Text.StringBuilder
  $lineCount = 0
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'git'
  $psi.Arguments = 'diff --cached --unified=0 --no-color'
  $psi.WorkingDirectory = (Get-Location).Path
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi

  try {
    [void]$proc.Start()

    while (-not $proc.StandardOutput.EndOfStream) {
      $lineCount += 1
      $lineText = [string]$proc.StandardOutput.ReadLine()

      if ($lineCount -gt 1) {
        if ($builder.Length -ge $safeMaxChars) { break }
        [void]$builder.Append("`n")
      }

      $remaining = $safeMaxChars - $builder.Length
      if ($remaining -le 0) { break }
      if ($lineText.Length -gt $remaining) {
        [void]$builder.Append($lineText.Substring(0, $remaining))
        break
      }

      [void]$builder.Append($lineText)
      if ($lineCount -ge $safeMaxLines) { break }
    }
  } finally {
    if ($proc -and -not $proc.HasExited) {
      try { $proc.Kill() } catch {}
    }
    if ($proc) {
      try { $proc.WaitForExit() } catch {}
      $proc.Dispose()
    }
  }

  return $builder.ToString()
}

function Extract-JsonObject([string]$Text) {
  $trimmed = Normalize-String $Text
  if (-not $trimmed) { return '' }

  if ($trimmed.StartsWith('```')) {
    $trimmed = $trimmed -replace '^```json\s*', ''
    $trimmed = $trimmed -replace '^```\s*', ''
    $trimmed = $trimmed -replace '\s*```$', ''
    $trimmed = $trimmed.Trim()
  }

  $start = $trimmed.IndexOf('{')
  $end = $trimmed.LastIndexOf('}')
  if ($start -ge 0 -and $end -gt $start) {
    return $trimmed.Substring($start, $end - $start + 1)
  }
  return $trimmed
}

function Get-ChatResponseText([object]$Response) {
  if ($Response -and $Response.choices -and $Response.choices.Count -gt 0) {
    return Normalize-String ([string]$Response.choices[0].message.content)
  }
  return ''
}

function Get-ResponsesText([object]$Response) {
  if (-not $Response) { return '' }

  $outputText = Normalize-String ([string]$Response.output_text)
  if ($outputText) { return $outputText }

  $chunks = @()
  foreach ($item in @($Response.output)) {
    if (-not $item) { continue }
    foreach ($part in @($item.content)) {
      if (-not $part) { continue }
      $text = Normalize-String ([string]$part.text)
      if ($text) {
        $chunks += $text
        continue
      }
      $alt = Normalize-String ([string]$part.output_text)
      if ($alt) { $chunks += $alt }
    }
  }

  return Normalize-String (($chunks -join "`n"))
}

function New-AiChatAttempt(
  [string]$ApiBaseUrl,
  [string]$Model,
  [string]$Instruction,
  [string]$UserPrompt,
  [bool]$UseDeveloper,
  [bool]$IncludeTemperature,
  [string]$Name
) {
  $endpoint = Resolve-AiEndpoint -Value $ApiBaseUrl -Kind 'chat'
  $leadRole = if ($UseDeveloper) { 'developer' } else { 'system' }
  $bodyObject = @{
    model = $Model
    messages = @(
      @{
        role = $leadRole
        content = $Instruction
      },
      @{
        role = 'user'
        content = $UserPrompt
      }
    )
  }
  if ($IncludeTemperature) {
    $bodyObject.temperature = 0.2
  }

  return [ordered]@{
    Name = $Name
    Kind = 'chat'
    Url = $endpoint.Url
    Model = $Model
    BodyObject = $bodyObject
  }
}

function New-AiResponsesAttempt(
  [string]$ApiBaseUrl,
  [string]$Model,
  [string]$Instruction,
  [string]$UserPrompt,
  [string]$Name
) {
  $endpoint = Resolve-AiEndpoint -Value $ApiBaseUrl -Kind 'responses'
  $bodyObject = @{
    model = $Model
    instructions = $Instruction
    input = $UserPrompt
  }

  return [ordered]@{
    Name = $Name
    Kind = 'responses'
    Url = $endpoint.Url
    Model = $Model
    BodyObject = $bodyObject
  }
}

function Invoke-AiAttempt([object]$Attempt, [hashtable]$Headers) {
  $body = $Attempt.BodyObject | ConvertTo-Json -Depth 12
  Write-Step ("Calling AI API (" + [string]$Attempt.Model + ')')
  Write-Ai ('attempt=' + [string]$Attempt.Name)
  Write-Ai ('endpoint=' + [string]$Attempt.Url)

  try {
    $resp = Invoke-RestMethod -Method Post -Uri $Attempt.Url -Headers $Headers -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 90
  } catch {
    $errorDetails = Get-ErrorRecordDetails $_
    $statusCode = Get-ExceptionStatusCode $_.Exception
    $responseBody = Get-ExceptionResponseBody $_.Exception
    if (-not $responseBody -and $errorDetails) {
      $responseBody = $errorDetails
    }
    $exceptionMessages = @(Get-ExceptionMessages $_.Exception)
    $fallbackSummary = if ($errorDetails) {
      $errorDetails
    } elseif ($exceptionMessages.Count -gt 0) {
      $exceptionMessages -join ' | '
    } else {
      $_.Exception.Message
    }
    $summary = Get-AiErrorSummary -ResponseBody $responseBody -FallbackMessage $fallbackSummary
    Write-Ai ('request failed: ' + $summary)
    if ($responseBody) {
      Write-Ai 'error body:'
      Write-Host $responseBody
    }
    Write-Ai 'request body preview:'
    Write-Host (Limit-Text $body 1200)

    return @{
      Ok = $false
      AttemptName = [string]$Attempt.Name
      StatusCode = $statusCode
      Summary = $summary
      ResponseBody = $responseBody
      ExceptionMessage = Normalize-String ($exceptionMessages -join ' | ')
    }
  }

  $content = if ([string]$Attempt.Kind -eq 'responses') {
    Get-ResponsesText $resp
  } else {
    Get-ChatResponseText $resp
  }

  if (-not $content) {
    Write-Ai 'request failed: AI response content is empty.'
    return @{
      Ok = $false
      AttemptName = [string]$Attempt.Name
      StatusCode = 0
      Summary = 'AI response content is empty.'
      ResponseBody = ''
      ExceptionMessage = 'AI response content is empty.'
    }
  }

  return @{
    Ok = $true
    AttemptName = [string]$Attempt.Name
    Content = $content
  }
}

function New-AiPrompt([string]$Files, [string]$Stat, [string]$Patch, [int]$BulletLimit) {
  return @"
Generate a Chinese git commit suggestion from staged changes.
Return JSON only with shape:
{"type":"fix|feat|style|chore|refactor|docs|debug","subject":"<=40 chars","bullets":["0-$BulletLimit items, each <=50 chars"]}

Rules:
1) JSON only, no markdown.
2) subject and bullets MUST be Simplified Chinese.
3) subject MUST describe the most important concrete change, not file count or generic wording.
4) Do not use generic subjects like "更新代码改动", "提交当前改动", "更新文件变更".
5) Prefer deriving subject from the strongest summary bullet when appropriate.
6) bullets can be [] and should adapt to change scope (0-$BulletLimit items).

Files:
$Files

Stats:
$Stat

Patch:
$Patch
"@
}

function Try-ApplyAiMessage([string]$CurrentType, [string]$CurrentSubject, [string[]]$CurrentBullets) {
  $settings = $script:AiCommitSettings
  if (-not $settings) {
    throw 'AI enabled but Auto Commit settings are not resolved.'
  }

  $files = (git diff --cached --name-only | Out-String).Trim()
  $stat = (git diff --cached --stat | Out-String).Trim()
  $patch = Get-LimitedGitDiffPreview -MaxChars 12000 -MaxLines 400

  $userPrompt = New-AiPrompt -Files $files -Stat $stat -Patch $patch -BulletLimit $resolvedMaxBullets
  $instruction = 'You are a senior engineer. Output JSON only. Every textual field must be Simplified Chinese.'

  $contentRaw = ''

  if ([string]$settings.Channel -eq 'agent') {
    Write-Ai ('channel=agent (' + [string]$settings.Agent + ')')
    if ($settings.AgentModel) { Write-Ai ('agent model=' + [string]$settings.AgentModel) }
    Write-Ai 'request: summarize staged diff and generate commit JSON via local agent'
    $agentPrompt = $instruction + "`n`n" + $userPrompt
    $agentResult = Invoke-AiCommitAgentGeneration -Agent ([string]$settings.Agent) -AgentModel ([string]$settings.AgentModel) -Prompt $agentPrompt
    $contentRaw = Normalize-String (Get-AiCommitAgentContent $agentResult)
    if (-not $contentRaw) {
      if ($agentResult.TimedOut) { throw 'Local agent timed out before returning a commit message.' }
      $detail = Normalize-String ([string]$agentResult.Stderr)
      if ($detail) { throw ('Local agent returned no commit message: ' + (Limit-Text $detail 400)) }
      throw ('Local agent returned no commit message (exit code ' + [string]$agentResult.ExitCode + ').')
    }
    if ($agentResult.ExitCode -ne 0) {
      Write-Ai ('local agent exited with code ' + [string]$agentResult.ExitCode + ', attempting to parse its output')
    }
  } else {
    $apiKey = [string]$settings.ApiKey
    if (-not $apiKey) {
      throw 'AI enabled but no API key: configure an Auto Commit profile in the App, or pass -ApiKey / AI_COMMIT_API_KEY.'
    }

    $model = [string]$settings.Model
    Write-Ai ('model=' + $model)
    $apiBaseUrl = [string]$settings.ApiBaseUrl
    $configuredEndpointKind = Get-AiConfiguredEndpointKind $apiBaseUrl
    $isGpt5Like = Test-Gpt5LikeModel $model
    $attempts = New-Object System.Collections.Generic.List[object]

    if ($configuredEndpointKind -eq 'responses') {
      $null = $attempts.Add((New-AiResponsesAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -Name 'responses-primary'))
      if ($isGpt5Like) {
        $null = $attempts.Add((New-AiChatAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -UseDeveloper $true -IncludeTemperature $false -Name 'chat-developer-fallback'))
        $null = $attempts.Add((New-AiChatAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -UseDeveloper $false -IncludeTemperature $true -Name 'chat-system-fallback'))
      }
    } else {
      $null = $attempts.Add((New-AiChatAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -UseDeveloper $false -IncludeTemperature $true -Name 'chat-system-primary'))
      if ($isGpt5Like) {
        $null = $attempts.Add((New-AiChatAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -UseDeveloper $true -IncludeTemperature $false -Name 'chat-developer-fallback'))
        $null = $attempts.Add((New-AiResponsesAttempt -ApiBaseUrl $apiBaseUrl -Model $model -Instruction $instruction -UserPrompt $userPrompt -Name 'responses-fallback'))
      }
    }

    if ($attempts.Count -eq 0) {
      throw 'AI request configuration is empty.'
    }

    $headers = @{
      Authorization = ("Bearer " + $apiKey)
    }

    Write-Ai 'request: summarize staged diff and generate commit JSON'
    $lastFailure = $null
    for ($index = 0; $index -lt $attempts.Count; $index++) {
      $attempt = $attempts[$index]
      $result = Invoke-AiAttempt -Attempt $attempt -Headers $headers
      if ($result.Ok) {
        $contentRaw = Normalize-String ([string]$result.Content)
        Write-Ai ('response accepted via ' + [string]$result.AttemptName)
        break
      }

      $lastFailure = $result
      if ($index -ge ($attempts.Count - 1)) { break }
      if (-not (Should-TryAiFallback $result)) { break }
      Write-Ai ('fallback next=' + [string]$attempts[$index + 1].Name)
    }

    if (-not $contentRaw) {
      if ($lastFailure) {
        throw (Format-AiFailure $lastFailure)
      }
      throw 'AI response content is empty.'
    }
  }

  $jsonText = Extract-JsonObject $contentRaw
  Write-Ai 'raw response:'
  Write-Host $jsonText

  $ai = $null
  if ($jsonText) {
    try { $ai = $jsonText | ConvertFrom-Json } catch { $ai = $null }
  }
  if (-not $ai) {
    Write-Ai 'AI response is not strict JSON; using lenient text parsing'
  }

  $nextType = $CurrentType
  if (-not $nextType -and $ai) {
    $nextType = (Normalize-String ([string]$ai.type)).ToLower()
  }

  $nextSubject = $CurrentSubject
  if (-not $nextSubject -and $ai) {
    $nextSubject = Normalize-String ([string]$ai.subject)
  }
  if (-not $nextSubject) {
    $nextSubject = Get-SubjectFromAiText $contentRaw
  }
  # 标题自带 `<type>: ` 前缀时拆出来，避免拼成 `fix:feat: ...`。
  if ($nextSubject -match '^([a-zA-Z][a-zA-Z0-9/_.-]*)(\s*\([^)]*\))?!?[:：]\s*(.+)$') {
    if (-not $nextType) { $nextType = $matches[1].ToLower() }
    $nextSubject = $matches[3].Trim()
  }

  $nextBullets = @($CurrentBullets)
  if ($nextBullets.Count -eq 0) {
    if ($ai -and $ai.bullets) {
      $nextBullets = @($ai.bullets | ForEach-Object { Normalize-String ([string]$_) } | Where-Object { $_ })
    } elseif (-not $ai) {
      $nextBullets = Get-BulletsFromAiText $contentRaw
    }
  }
  $nextBullets = Normalize-CommitBullets -Items $nextBullets -Limit $resolvedMaxBullets

  $reviewReason = ''
  if (-not $nextSubject) {
    $reviewReason = 'no usable subject'
  } elseif (-not (Contains-Cjk $nextSubject)) {
    $reviewReason = 'subject is not Chinese'
  }

  return @{
    Type = $nextType
    Subject = $nextSubject
    Bullets = $nextBullets
    NeedsReview = [bool]$reviewReason
    ReviewReason = $reviewReason
  }
}

if (-not (Test-Path '.git')) {
  throw 'Current directory is not a git repository root.'
}

$resolvedMaxBullets = Resolve-MaxBullets $MaxBullets
$script:AiCommitSettings = $null

if ($UseAi) {
  $script:AiCommitSettings = Resolve-AiCommitSettings -ExplicitConfigPath $AppConfig -ApiBaseUrl $ApiBaseUrl -ApiKey $ApiKey -Model $Model -Channel $Channel -Agent $Agent -AgentModel $AgentModel -MaxBullets $MaxBullets -Log { param($message) Write-Ai $message }
  $resolvedMaxBullets = [int]$script:AiCommitSettings.MaxBullets
  Write-Ai ('channel=' + [string]$script:AiCommitSettings.Channel + ' source=' + [string]$script:AiCommitSettings.Source)
  if ($script:AiCommitSettings.ConfigPath) { Write-Ai ('app config=' + [string]$script:AiCommitSettings.ConfigPath) }
  if ([string]$script:AiCommitSettings.Channel -eq 'agent') {
    $agentLabel = [string]$script:AiCommitSettings.Agent
    if ($script:AiCommitSettings.AgentModel) { $agentLabel = $agentLabel + ' model=' + [string]$script:AiCommitSettings.AgentModel }
    Write-Ai ('agent=' + $agentLabel)
  } else {
    Write-Ai ('model=' + [string]$script:AiCommitSettings.Model)
  }
}

if ($IncludeUntracked) {
  Write-Step 'git add .'
  git add .
} elseif ($All) {
  Write-Step 'git add -A'
  git add -A
} else {
  Write-Step 'git add -u'
  git add -u
}

git diff --cached --quiet
if ($LASTEXITCODE -eq 0) {
  Write-Step 'No staged changes. Skip commit.'
  exit 0
}

$changedFiles = @(git diff --cached --name-only)
Write-Step ("staged file count: " + [string](@($changedFiles).Count))

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($SplitDryRun) {
  $Split = $true
}

if ($Split) {
  $planScript = Join-Path $scriptDir 'ai_split_plan.ps1'
  $applyScript = Join-Path $scriptDir 'apply_split_plan.ps1'
  if (-not (Test-Path $planScript)) {
    throw ('Missing split plan script: ' + $planScript)
  }
  if (-not (Test-Path $applyScript)) {
    throw ('Missing split apply script: ' + $applyScript)
  }

  $planParams = @{
    MaxBatches = $SplitMaxBatches
  }
  if ($UseAi) {
    $planParams.UseAi = $true
    $planParams.Channel = [string]$script:AiCommitSettings.Channel
    if ($script:AiCommitSettings.ApiBaseUrl) { $planParams.ApiBaseUrl = [string]$script:AiCommitSettings.ApiBaseUrl }
    if ($script:AiCommitSettings.ApiKey) { $planParams.ApiKey = [string]$script:AiCommitSettings.ApiKey }
    if ($script:AiCommitSettings.Model) { $planParams.Model = [string]$script:AiCommitSettings.Model }
    if ($script:AiCommitSettings.Agent) { $planParams.Agent = [string]$script:AiCommitSettings.Agent }
    if ($script:AiCommitSettings.AgentModel) { $planParams.AgentModel = [string]$script:AiCommitSettings.AgentModel }
  }
  $planParams.AppConfig = $AppConfig
  $planParams.MaxBullets = $resolvedMaxBullets

  Write-Step 'stage: split plan generation'
  $planResult = & $planScript @planParams

  $planPath = ''
  if ($planResult) {
    if ($planResult -is [string]) {
      $planPath = Normalize-String $planResult
    } elseif ($planResult.planPath) {
      $planPath = Normalize-String ([string]$planResult.planPath)
    }
  }
  if (-not $planPath -or -not (Test-Path $planPath)) {
    throw 'Split plan generation failed: plan path is empty or missing.'
  }

  Write-Step ('split plan: ' + $planPath)

  if ($SplitDryRun -or $DryRun) {
    Write-Step '[split-dry-run] Plan generated. Skip apply/commit.'
    try {
      Write-Host (Get-Content -Raw -Path $planPath)
    } catch { }
    exit 0
  }

  Write-Step 'stage: apply split plan'
  & $applyScript -PlanPath $planPath -MaxBullets $resolvedMaxBullets
  Write-Step 'Done.'
  exit 0
}

$typeProvided = -not [string]::IsNullOrWhiteSpace($Type)
$subjectProvided = -not [string]::IsNullOrWhiteSpace($Subject)
$fallbackType = Resolve-CommitTypeFromFiles $changedFiles

if ($typeProvided) {
  $Type = (Normalize-String $Type).ToLower()
  if (-not (Is-ValidCommitType $Type)) {
    throw ('Invalid --type: ' + $Type + '. Allowed: fix|feat|style|chore|refactor|docs|debug')
  }
}

$aiNeedsReview = $false
$aiReviewReason = ''

if ($UseAi) {
  Write-Step 'stage: AI message generation'
  try {
    $aiResult = Try-ApplyAiMessage $Type $Subject $Bullet
    if ($aiResult.Type -and (Is-ValidCommitType ([string]$aiResult.Type))) {
      $Type = (Normalize-String ([string]$aiResult.Type)).ToLower()
    }
    if ($aiResult.Subject) { $Subject = [string]$aiResult.Subject }
    $Bullet = @($aiResult.Bullets)
    $aiNeedsReview = [bool]$aiResult.NeedsReview
    $aiReviewReason = [string]$aiResult.ReviewReason
    Write-Ai ("final type=" + $Type)
    Write-Ai ("final subject=" + $Subject)
    if ($Bullet.Count -gt 0) {
      Write-Ai 'final bullets:'
      foreach ($item in $Bullet) {
        if ($item) { Write-Host ("  - " + [string]$item) }
      }
    }
  } catch {
    throw ("AI message generation failed, abort commit: " + $_.Exception.Message)
  }
}

# $Type 带 ValidateSet，空串会触发参数校验；这里只在下发过类型时归一化。
if (-not [string]::IsNullOrWhiteSpace($Type)) { $Type = (Normalize-String $Type).ToLower() }
$Subject = Normalize-String $Subject
$Bullet = Normalize-CommitBullets -Items $Bullet -Limit $resolvedMaxBullets

if (-not $subjectProvided -and (Test-GenericSubject $Subject) -and $Bullet.Count -gt 0) {
  $summarySubject = Get-SubjectFromBullets $Bullet
  if ($summarySubject) {
    $Subject = $summarySubject
    Write-Ai ("subject derived from summary=" + $Subject)
  }
}

if ($typeProvided) {
  # honor explicit --type
} elseif (-not (Is-ValidCommitType $Type)) {
  if (Is-ValidCommitType $fallbackType) {
    $Type = $fallbackType
    Write-Ai ("type fallback from files=" + $Type)
  } else {
    $Type = 'fix'
  }
}

if (-not $Type) { $Type = 'fix' }
if (-not $Subject) {
  $Subject = Get-DefaultChineseSubject (@($changedFiles).Count)
}

$title = ($Type + ':' + $Subject)

Write-Step 'Commit message:'
Write-Host ("  " + $title)
foreach ($b in $Bullet) {
  if ($b) { Write-Host ("  - " + [string]$b) }
}

if ($DryRun) {
  Write-Step '[dry-run] Skip git commit'
  exit 0
}

# AI 输出不达标时不直接丢弃：上面的草案会进入 App 的失败接管卡，用户可查看/修改后手动提交。
if ($UseAi -and -not $subjectProvided -and $aiNeedsReview) {
  throw ('AI output needs review (' + $aiReviewReason + '). A draft was printed above; edit and commit it from the app rescue card, or rerun with -Subject/-Bullet.')
}

$messageLines = @($title)
foreach ($b in $Bullet) {
  if (-not $b) { continue }
  $messageLines += ('')
  $messageLines += ('- ' + [string]$b)
}
$commitBody = ($messageLines -join "`n")

$msgFile = New-TempUtf8FilePath
try {
  Write-Utf8NoBomFile -Path $msgFile -Content $commitBody
  Write-Step ('git commit --quiet -F ' + $msgFile)
  git -c i18n.commitEncoding=utf-8 commit --quiet -F $msgFile
  Write-Step ('commit subject: ' + $title)
  Write-Step 'Done.'
} finally {
  if (Test-Path $msgFile) {
    Remove-Item -Path $msgFile -Force -ErrorAction SilentlyContinue
  }
}
