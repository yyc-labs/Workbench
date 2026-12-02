/**
 * Grok CLI session provider.
 *
 * Discovery (verified on a real corpus): ~/.grok/sessions/<encodeURIComponent(cwd)>/<uuid>/chat_history.jsonl.
 * Unlike claude buckets the directory name is reversible, so cwd is decoded
 * back from the path. Parsing: top-level type=user rows carry content block
 * arrays, assistant rows carry a plain string; system/reasoning rows skip.
 * The session id is the containing directory name (no id field inside rows).
 * Resume is enabled from `grok --help` (`-r, --resume [<SESSION_ID>]`);
 * incremental read stays off until verified.
 */
import { builtinAgentLaunchTemplate } from '../../../../../shared/agentHistory/agentLaunch'
import { AGENT_HISTORY_LIMITS, type AgentHistoryProjectContext, type AgentHistorySession } from '../../../../../shared/types/agentHistory'
import type { AgentHistoryDataSource } from '../../datasource/types'
import { joinLogicPath, listJsonlSessionFiles } from '../../file-discovery'
import { readSessionMessagePage } from '../../fulltext/extract'
import { identityForNamespace } from '../../path-normalizer'
import { createSessionKey } from '../../session-identity'
import { createSessionAccumulator, parseJsonLine, readJsonlLines } from '../shared/jsonl-parser'
import { isSystemInjectedText } from '../shared/row-shapes'
import { AgentHistoryFileError, type AgentHistoryProvider, type DiscoverResult, type ParseSessionOptions, type SessionCandidate } from '../types'

// v2：整段系统注入行归系统卡（与分页读取同一归类），旧缓存需失效重解析。
// v3：跟随分类器扩展（local-command-caveat / [SYSTEM NOTIFICATION 归系统卡）失效重解析。
export const GROK_PARSER_VERSION = 3

const TITLE_MAX_LENGTH = 120
const SESSION_FILE_NAME = 'chat_history.jsonl'

interface GrokRow {
  type?: string
  timestamp?: string | number
  content?: unknown
}

/** `<user_info>`/`<system-reminder>` preambles are injected, not the human prompt. */
function isBoilerplate(text: string): boolean {
  return text.startsWith('<user_info>') || text.startsWith('<system-reminder>') || text.startsWith('<command-name>')
}

function titleText(text: string): string | null {
  if (isBoilerplate(text)) return null
  const query = /<user_query>([\s\S]*?)<\/user_query>/.exec(text)
  const resolved = (query ? query[1] : text).trim()
  if (!resolved || isBoilerplate(resolved)) return null
  return resolved.length > TITLE_MAX_LENGTH ? `${resolved.slice(0, TITLE_MAX_LENGTH)}…` : resolved
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => (block as { type?: unknown } | null)?.type === 'text')
    .map((block) => String((block as { text?: unknown }).text ?? ''))
    .join('\n')
    .trim()
}

function pathSegments(filePath: string): string[] {
  return filePath.split(/[\\/]+/)
}

/** Bucket (encoded cwd) is two levels up from the session dir; uuid one level up. */
function decodeCwdFromPath(filePath: string): string | null {
  const segments = pathSegments(filePath)
  const bucket = segments[segments.length - 3]
  if (!bucket) return null
  try {
    return decodeURIComponent(bucket)
  } catch {
    return null
  }
}

function sessionIdFromPath(filePath: string): string | null {
  const segments = pathSegments(filePath)
  const dir = segments[segments.length - 2]
  return dir && /^[A-Za-z0-9._-]{1,128}$/.test(dir) ? dir : null
}

export function createGrokAgentHistoryProvider(deps: { getHomeDir: () => string }): AgentHistoryProvider {
  return {
    id: 'grok',
    // `grok --help` 里有 `-r, --resume [<SESSION_ID>]`，会话 id 取自目录名，形状对得上。
    capabilities: { preview: true, fullTranscript: true, incrementalRead: false, nativeResume: true },
    launch: builtinAgentLaunchTemplate('grok'),
    parserVersion: GROK_PARSER_VERSION,
    readMessages: (candidate, dataSource, before, limit) => readSessionMessagePage(dataSource, 'grok', candidate.filePath, before, limit),

    async discover(context: AgentHistoryProjectContext, dataSource: AgentHistoryDataSource, signal?: AbortSignal): Promise<DiscoverResult> {
      const base = await resolveHomeBase(dataSource, deps.getHomeDir)
      const sessionsRoot = joinLogicPath(base, '.grok', 'sessions')
      if (!(await dataSource.stat(sessionsRoot, signal))) {
        throw new AgentHistoryFileError('SOURCE_UNAVAILABLE', 'grok sessions root not found')
      }
      const bucketDir = joinLogicPath(sessionsRoot, encodeURIComponent(context.posixPath ?? context.nativePath))
      const listing = await listJsonlSessionFiles(dataSource, bucketDir, {
        maxFiles: AGENT_HISTORY_LIMITS.maxCandidateFiles,
        recursive: true,
        signal,
        fileFilter: (name) => name === SESSION_FILE_NAME,
      })
      return { candidates: listing.files.map(toCandidate), truncated: listing.truncated }
    },

    async getRootDir(context: AgentHistoryProjectContext, dataSource: AgentHistoryDataSource): Promise<string | null> {
      if (dataSource.homeDir) {
        const home = await dataSource.homeDir()
        return home === null ? null : home + '/.grok/sessions'
      }
      return deps.getHomeDir() + '/.grok/sessions'
    },

    async parseSession(candidate: SessionCandidate, dataSource: AgentHistoryDataSource, options?: ParseSessionOptions): Promise<AgentHistorySession> {
      const accumulator = createSessionAccumulator({
        previewMessageCount: AGENT_HISTORY_LIMITS.previewMessageCount,
        previewTextMaxLength: AGENT_HISTORY_LIMITS.previewTextMaxLength,
      })
      let title: string | null = null

      for await (const line of readJsonlLines(dataSource, candidate.filePath, options?.signal)) {
        const row = parseJsonLine<GrokRow>(line)
        if (!row || typeof row.type !== 'string') continue
        if (row.type === 'user') {
          accumulator.touch(row.timestamp)
          const text = textFromContent(row.content)
          if (text) {
            // 整段系统注入不是人敲的话：归系统卡，不丢弃也不抢标题（与分页读取同一归类）。
            const injected = isSystemInjectedText(text)
            accumulator.addMessage({ role: injected ? 'system' : 'user', text, timestamp: row.timestamp })
            if (!injected && title === null) title = titleText(text)
          }
        } else if (row.type === 'assistant') {
          accumulator.touch(row.timestamp)
          const text = textFromContent(row.content)
          if (text) accumulator.addMessage({ role: 'assistant', text, timestamp: row.timestamp })
        }
        // Other row types (system prompt, reasoning, …) are skipped by whitelist.
      }

      const summary = accumulator.summary()
      const sessionId = sessionIdFromPath(candidate.filePath)
      return {
        sessionKey: createSessionKey({ agent: 'grok', namespaceId: dataSource.namespaceId, filePath: identityForNamespace(dataSource.namespaceId, candidate.filePath), nativeSessionId: sessionId }),
        agent: 'grok',
        updatedAt: summary.updatedAt ?? new Date(candidate.mtimeMs).toISOString(),
        sessionId,
        title,
        cwd: decodeCwdFromPath(candidate.filePath),
        branch: null,
        model: null,
        createdAt: summary.createdAt,
        messageCount: summary.messageCount,
        previewMessages: summary.previewMessages,
        source: {
          filePath: candidate.filePath,
          mtimeMs: candidate.mtimeMs,
          sizeBytes: candidate.sizeBytes,
          parserVersion: GROK_PARSER_VERSION,
        },
      }
    },
  }
}

async function resolveHomeBase(dataSource: AgentHistoryDataSource, fallbackGetHomeDir: () => string): Promise<string> {
  if (dataSource.homeDir) {
    const home = await dataSource.homeDir()
    if (home === null) throw new AgentHistoryFileError('SOURCE_UNAVAILABLE', 'grok sessions root not found: wsl home unresolvable')
    return home
  }
  return fallbackGetHomeDir()
}

function toCandidate(file: { filePath: string; mtimeMs: number; sizeBytes: number }): SessionCandidate {
  return { agent: 'grok', filePath: file.filePath, mtimeMs: file.mtimeMs, sizeBytes: file.sizeBytes }
}
