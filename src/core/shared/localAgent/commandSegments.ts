/**
 * 命令分段器（纯逻辑，主/worker/renderer/测试共用）：把一条 shell 命令按 `;` `&&` `||`、
 * 换行与单个 `|` 切成段，引号内的分隔符不算分段（避免 `"rm -rf a && b"` 这类误拆）。
 *
 * 单独成文件是依赖方向决定的：`commandPolicy` 用它做风险分级，`commandRules` 用它判断
 * 「这条命令能不能被项目规则放行」。规则层若直接 import 策略层，会和
 * `commandPolicy -> commandRules`（取匹配函数）形成循环依赖，所以最底层的分段逻辑独立在这里。
 */
export function parseCommandSegments(command: string): { segments: string[]; parsed: boolean; reason?: string } {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let parsed = true
  let reason: string | undefined
  const push = () => {
    if (current.trim()) segments.push(current.trim())
    current = ''
  }
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]
    if (quote) {
      current += char
      if (char === quote && command[index - 1] !== '\\') quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    const two = command.slice(index, index + 2)
    if (two === '&&' || two === '||') {
      push()
      index += 1
      continue
    }
    if (char === '|' || char === ';' || char === '\n' || char === '\r') {
      push()
      continue
    }
    current += char
  }
  push()
  if (quote) {
    parsed = false
    reason = 'unbalanced-quote'
  }
  return { segments, parsed, reason }
}
