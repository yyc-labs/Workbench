import type { RequirementGeneratedMeta, RequirementPriority, RequirementScheduleMode } from '../types/requirement'

const TITLE_LIMIT = 60
const REASON_LIMIT = 120
const TAG_LIMIT = 6
const TAG_LENGTH_LIMIT = 16

/** 两条通道共用同一份提示词：只要求一个 JSON 对象，方便解析与容错。 */
export function buildRequirementMetaPrompt(description: string, now: Date = new Date()): string {
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]
  const day = now.toISOString().slice(0, 10)
  return [
    '你是需求元信息生成器，只做这一件事：不要读取任何文件、不要执行命令、不要分析代码库、不要输出解释或道歉，回复的全部内容就是最后一行的一个 JSON 对象。',
    `JSON 字段：{"title":string,"priority":"high"|"normal"|"low","tags":string[],"scheduleMode":"today"|"tonight"|"tomorrow"|"dayAfterTomorrow"|"weekend"|null,"reason":string}`,
    '要求：title 用一句话概括要做的事（不超过 30 个字，动宾结构，不要标点结尾）；tags 至多 4 个短词；scheduleMode 只在描述明确提到时间时给，否则 null；reason 用一句话说明优先级和排期的判断依据（没有依据就留空字符串）。',
    '即使描述含糊或不完整，也必须按上述字段尽力给出一份最合理的 JSON，而不是拒绝回答。',
    `今天是 ${day}（${weekday}）。`,
    '需求描述：',
    description.trim().slice(0, 4000),
  ].join('\n')
}

const HIGH_PRIORITY_RE = /(紧急|加急|立刻|马上|尽快|优先处理|重要|阻塞|卡住|asap|urgent|blocking|critical)/i
const LOW_PRIORITY_RE = /(有空|闲了|不着急|不急|以后|有空再|someday|later|low priority|no rush)/i

function clampText(value: string, limit: number): string {
  const trimmed = value
    .trim()
    .replace(/[\r\n]+/g, ' ')
    .replace(/[。．.，,；;：:!！?？]+$/u, '')
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

function firstSentence(description: string): string {
  const lines = description
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('![') && !line.startsWith('#'))
  // 只剩图片引用或小标题时不硬凑标题，交给外层占位。
  if (lines.length === 0) return ''
  const sentence = (lines[0] ?? '').split(/[。！？；\n]/u)[0] ?? lines[0] ?? ''
  return sentence.trim()
}

/** 没跑通模型时的兜底：从描述里直接抠标题、优先级、时间、标签。 */
export function heuristicsRequirementMeta(description: string): RequirementGeneratedMeta {
  const text = description.trim()
  const title = clampText(firstSentence(text), TITLE_LIMIT) || '未命名需求'

  let priority: RequirementPriority = 'normal'
  if (HIGH_PRIORITY_RE.test(text)) priority = 'high'
  else if (LOW_PRIORITY_RE.test(text)) priority = 'low'

  let scheduleMode: RequirementScheduleMode | null = null
  if (/(今晚|今夜|晚上做|tonight|this evening)/i.test(text)) scheduleMode = 'tonight'
  else if (/(明天|明天上午|明天下午|tomorrow)/i.test(text)) scheduleMode = 'tomorrow'
  else if (/(后天|the day after tomorrow)/i.test(text)) scheduleMode = 'dayAfterTomorrow'
  else if (/(周末|周六|周日|星期六|星期日|weekend)/i.test(text)) scheduleMode = 'weekend'
  else if (/(今天|上午|下午|today)/i.test(text)) scheduleMode = 'today'

  const tags: string[] = []
  for (const match of text.matchAll(/#([\p{L}\p{N}_-]{1,16})/gu)) {
    if (match[1] && !tags.includes(match[1])) tags.push(match[1])
  }
  const keywordTags: Array<[RegExp, string]> = [
    [/(bug|报错|崩溃|异常|修复|fix|crash)/i, '缺陷'],
    [/(重构|refactor)/i, '重构'],
    [/(文档|README|注释|doc)/i, '文档'],
    [/(测试|test|单测)/i, '测试'],
    [/(性能|卡顿|优化|慢|perf)/i, '性能'],
    [/(界面|样式|UI|前端|视觉|ui)/i, '界面'],
    [/(接口|后端|服务|api)/i, '接口'],
    [/(安全|权限|鉴权)/i, '安全'],
  ]
  for (const [pattern, tag] of keywordTags) {
    if (tags.length >= TAG_LIMIT) break
    if (pattern.test(text) && !tags.includes(tag)) tags.push(tag)
  }

  return {
    title,
    priority,
    tags: tags.slice(0, TAG_LIMIT),
    scheduleMode,
    reason: null,
  }
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const tag = clampText(item.replace(/^#/, ''), TAG_LENGTH_LIMIT)
    if (tag) seen.add(tag)
  }
  return [...seen].slice(0, TAG_LIMIT)
}

function normalizePriority(value: unknown): RequirementPriority {
  return value === 'high' || value === 'low' ? value : 'normal'
}

function normalizeScheduleMode(value: unknown): RequirementScheduleMode | null {
  return value === 'today' || value === 'tonight' || value === 'tomorrow' || value === 'dayAfterTomorrow' || value === 'weekend' ? value : null
}

/** 从自由文本里按字符串感知地抠出所有平衡的 {...} 块（CLI 输出常夹带日志与多个对象）。 */
function extractBalancedBlocks(text: string): string[] {
  const blocks: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      if (depth > 0) inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        blocks.push(text.slice(start, i + 1))
        start = -1
      }
    }
  }
  return blocks
}

function metaLikeKeys(parsed: Record<string, unknown>): boolean {
  return ['title', 'name', 'summary'].some((key) => typeof parsed[key] === 'string' && (parsed[key] as string).trim())
}

function parseJsonObject(candidate: string): Record<string, unknown> | null {
  for (const attempt of [candidate, candidate.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const parsed = JSON.parse(attempt)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      // try repaired form
    }
  }
  return null
}

/** 从模型/CLI 的自由输出里取出 JSON 对象：允许裹围栏、允许前后夹带解释或其他花括号文本。 */
export function parseRequirementMetaOutput(raw: string): Record<string, unknown> | null {
  const text = raw.trim()
  if (!text) return null

  const candidates = [text]
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  candidates.push(...extractBalancedBlocks(text))

  let firstParsed: Record<string, unknown> | null = null
  for (const candidate of candidates) {
    const parsed = parseJsonObject(candidate)
    if (parsed) {
      if (metaLikeKeys(parsed)) return parsed
      firstParsed ??= parsed
    }
  }
  return firstParsed
}

/** 输出里可能有多个可用的 JSON 建议：全部提取出来供用户挑，标题相同的只留一份。 */
export function extractRequirementMetaCandidates(raw: string, limit = 4): RequirementGeneratedMeta[] {
  const seen = new Set<string>()
  const out: RequirementGeneratedMeta[] = []
  for (const block of extractBalancedBlocks(raw ?? '')) {
    const parsed = parseJsonObject(block)
    if (!parsed) continue
    const meta = toRequirementMeta(parsed)
    if (!meta || seen.has(meta.title)) continue
    seen.add(meta.title)
    out.push(meta)
    if (out.length >= limit) break
  }
  return out
}

export function toRequirementMeta(parsed: Record<string, unknown>): RequirementGeneratedMeta | null {
  const titleValue = [parsed.title, parsed.name, parsed.summary].find((value) => typeof value === 'string' && value.trim()) ?? ''
  const title = clampText(titleValue as string, TITLE_LIMIT)
  if (!title) return null
  const reason = typeof parsed.reason === 'string' ? clampText(parsed.reason, REASON_LIMIT) : null
  return {
    title,
    priority: normalizePriority(parsed.priority),
    tags: normalizeTags(parsed.tags),
    scheduleMode: normalizeScheduleMode(parsed.scheduleMode),
    reason: reason || null,
  }
}
