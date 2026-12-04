/**
 * AI 对话正文里的项目相对路径识别：把「确认存在于项目内」的 `path[:行号]`
 * 转成可点内联引用，点击后在右 rail 工作区打开预览。
 *
 * token 规则复用 lib/markdownProjectFileLink（与转录页同一套，围栏/行内代码不参与），
 * 这里只补对话页需要的三件事：
 * - 存在性校验带缓存：流式正文每 40ms 变一次，只有没见过的路径才发 IPC；
 * - 校验防抖：正文持续增长时只在停顿后校验，不逐字刷 stat；
 * - 未命中结果短期过期：Agent 常先写文件、后提到它，下一秒应能变成链接。
 */
import { useEffect, useMemo, useState } from 'react'
import { LruCache } from '../../../shared/lruCache'
import { resolveCandidateRelativePath } from '../../lib/agentHistoryFileLinks'
import { extractInlineFileLinkTokens, inlineProjectFileLinkTokens, type MarkdownFileRefTarget } from '../../lib/markdownProjectFileLink'

type FileExistence = { exists: boolean; checkedAt: number }

/** 正文多写反引号（模型最常用 `` `src/a.ts:12` ``），行内代码里的整段路径也算引用。 */
const LINK_OPTIONS = { includeInlineCode: true }

const EXISTS_CACHE_ENTRIES = 512
const EXISTS_CACHE = new LruCache<string, FileExistence>(EXISTS_CACHE_ENTRIES)
/** 命中的路径长期有效（文件存在），但没有上限时整个会话出现过的路径会全部留住，故统一套 LRU。 */
const EXISTS_IN_FLIGHT = new Map<string, Promise<boolean>>()
/** 未命中只留很短时间：文件可能刚被 Agent 写出来。 */
const MISS_TTL_MS = 4_000
/** 正文还在增长（流式）时，停顿这么久才做一次校验。 */
const VERIFY_DEBOUNCE_MS = 220

const EMPTY_TARGETS: ReadonlyMap<string, MarkdownFileRefTarget> = new Map()

function cacheKey(projectPath: string, relativePath: string): string {
  return `${projectPath}\u0000${relativePath}`
}

/** 项目内存在性校验：命中缓存直接返回，同一个路径的并发请求合并成一次 IPC。 */
async function projectFileExists(projectPath: string, relativePath: string): Promise<boolean> {
  const key = cacheKey(projectPath, relativePath)
  const cached = EXISTS_CACHE.get(key)
  if (cached && (cached.exists || Date.now() - cached.checkedAt < MISS_TTL_MS)) return cached.exists
  const inFlight = EXISTS_IN_FLIGHT.get(key)
  if (inFlight) return inFlight
  const task = window.electronAPI
    .statProjectFile(projectPath, relativePath)
    .then(() => true)
    .catch(() => false)
    .then((exists) => {
      EXISTS_CACHE.set(key, { exists, checkedAt: Date.now() })
      EXISTS_IN_FLIGHT.delete(key)
      return exists
    })
  EXISTS_IN_FLIGHT.set(key, task)
  return task
}

function sameTargets(a: ReadonlyMap<string, MarkdownFileRefTarget>, b: ReadonlyMap<string, MarkdownFileRefTarget>): boolean {
  if (a.size !== b.size) return false
  for (const [token, next] of b) {
    const current = a.get(token)
    if (!current || current.relativePath !== next.relativePath || current.line !== next.line || current.column !== next.column) return false
  }
  return true
}

/**
 * 正文 → 可点内联引用的 Markdown 文本。
 * 未校验通过的 token 原样保留：链接在正文停顿、校验完成后再出现，之后正文继续增长也不会闪回纯文本。
 */
export function useAgentBodyFileLinkMarkdown(projectPath: string, content: string): string {
  const tokens = useMemo(() => extractInlineFileLinkTokens(content, LINK_OPTIONS), [content])
  const [resolved, setResolved] = useState<ReadonlyMap<string, MarkdownFileRefTarget>>(EMPTY_TARGETS)

  useEffect(() => {
    if (!projectPath || tokens.length === 0) {
      setResolved((current) => (current.size === 0 ? current : EMPTY_TARGETS))
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const next = new Map<string, MarkdownFileRefTarget>()
        for (const item of tokens) {
          const relativePath = resolveCandidateRelativePath(projectPath, item.path)
          if (!relativePath) continue
          if (!(await projectFileExists(projectPath, relativePath))) continue
          if (cancelled) return
          next.set(item.token, { relativePath, line: item.line, column: item.column })
        }
        if (cancelled) return
        setResolved((current) => (sameTargets(current, next) ? current : next))
      })()
    }, VERIFY_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [projectPath, tokens])

  return useMemo(() => inlineProjectFileLinkTokens(content, resolved, LINK_OPTIONS), [content, resolved])
}
