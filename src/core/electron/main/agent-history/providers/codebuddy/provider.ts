/**
 * CodeBuddy-style provider (docs/todo/19 §8.2 codebuddy format — NOT claude-compatible; plan 20 stage 1).
 * Discovery: bucket dir under ~/.<agent>/projects, lowercase + single-dash
 * encoding. Parsing: type='message' rows with epoch-ms timestamps; the title
 * comes from a provider-specific summary row, otherwise the first user prompt.
 * WorkBuddy writes the same JSONL shape under ~/.workbuddy/projects but is a
 * desktop-only agent, so it is a thin wrapper here with launch off.
 * All IO goes through the routed data source.
 */
import { builtinAgentLaunchTemplate } from '../../../../../shared/agentHistory/agentLaunch'
import { AGENT_HISTORY_LIMITS, type AgentHistoryAgent, type AgentHistoryProjectContext, type AgentHistorySession } from '../../../../../shared/types/agentHistory'
import type { AgentHistoryDataSource } from '../../datasource/types'
import { type DiscoveryListing, joinLogicPath, listJsonlSessionFiles } from '../../file-discovery'
import { readSessionMessagePage } from '../../fulltext/extract'
import { encodeCodebuddyBucketName, identityForNamespace } from '../../path-normalizer'
import { createSessionKey } from '../../session-identity'
import { createResumableAccumulator, hashBuffer, type ResumableBaseline, splitCompleteLines } from '../shared/incremental-parser'
import { createSessionAccumulator, parseJsonLine, readJsonlLines } from '../shared/jsonl-parser'
import { extractUserQueryText, isSystemInjectedText } from '../shared/row-shapes'
import { AgentHistoryFileError, type AgentHistoryProvider, type DiscoverResult, type ParseSessionOptions, type SessionCandidate } from '../types'
import { appendConfiguredAgentHistoryAttachments } from './attachments'

// v5：`local-command-caveat` 与 `[SYSTEM NOTIFICATION` 也归系统卡（此前被当成用户诉求）；
// v4 是整段注入标签（system-reminder / task-notification 等）归系统卡，旧缓存需失效重解析。
// （v3 是兜底标题改纯文本：原先图片附件标签会整行占满标题。）
export const CODEBUDDY_PARSER_VERSION = 5

const TITLE_MAX_LENGTH = 120

export interface CodebuddyRow {
  type?: string
  timestamp?: number
  role?: string
  sessionId?: string
  cwd?: string
  summary?: unknown
  title?: unknown
  aiTitle?: unknown
  content?: Array<{ type?: string; text?: unknown }>
}

/** Agents whose session JSONL follows the CodeBuddy row shape. */
export type CodebuddyStyleAgent = Extract<AgentHistoryAgent, 'codebuddy' | 'workbuddy'>

export function createCodebuddyAgentHistoryProvider(deps: { getHomeDir: () => string }): AgentHistoryProvider {
  return createCodebuddyStyleAgentHistoryProvider('codebuddy', '.codebuddy', {
    ...deps,
    // Stage 0/6: resume verified against the real CLI (--resume / -r / resume).
    nativeResume: true,
    launch: builtinAgentLaunchTemplate('codebuddy'),
    parserVersion: CODEBUDDY_PARSER_VERSION,
    titleOf: readCodebuddyTitle,
  })
}

export interface CodebuddyStyleProviderDeps {
  getHomeDir: () => string
  /** 有无终端版（已对真实 CLI 验证过 resume）：仅桌面端为 false。 */
  nativeResume: boolean
  /** `null` = 无命令行入口，续聊与转交自动拉起都不可用。 */
  launch: AgentHistoryProvider['launch']
  parserVersion: number
  /** 标题行的读取规则（各家 summary 类行不同），非标题行返回 null。 */
  titleOf: (row: CodebuddyRow) => string | null
}

export function createCodebuddyStyleAgentHistoryProvider(agent: CodebuddyStyleAgent, homeDirName: string, deps: CodebuddyStyleProviderDeps): AgentHistoryProvider {
  return {
    id: agent,
    capabilities: { preview: true, fullTranscript: true, incrementalRead: true, nativeResume: deps.nativeResume },
    launch: deps.launch,
    parserVersion: deps.parserVersion,
    readMessages: (candidate, dataSource, before, limit) => readSessionMessagePage(dataSource, agent, candidate.filePath, before, limit),

    async discover(context: AgentHistoryProjectContext, dataSource: AgentHistoryDataSource, signal?: AbortSignal): Promise<DiscoverResult> {
      const base = await resolveHomeBase(dataSource, deps.getHomeDir, homeDirName)
      const projectsRoot = joinLogicPath(base, homeDirName, 'projects')
      if (!(await dataSource.stat(projectsRoot, signal))) {
        throw new AgentHistoryFileError('SOURCE_UNAVAILABLE', `${homeDirName} projects root not found`)
      }
      // WSL projects encode the cwd as seen inside the distro, not the UNC path.
      const bucketDir = joinLogicPath(projectsRoot, encodeCodebuddyBucketName(context.posixPath ?? context.nativePath))
      const listing: DiscoveryListing = await listJsonlSessionFiles(dataSource, bucketDir, {
        maxFiles: AGENT_HISTORY_LIMITS.maxCandidateFiles,
        signal,
      })
      return { candidates: listing.files.map((file) => toCandidate(agent, file)), truncated: listing.truncated }
    },

    async getRootDir(context: AgentHistoryProjectContext, dataSource: AgentHistoryDataSource): Promise<string | null> {
      if (dataSource.homeDir) {
        const home = await dataSource.homeDir()
        return home === null ? null : home + '/' + homeDirName + '/projects'
      }
      return deps.getHomeDir() + '/' + homeDirName + '/projects'
    },

    async parseIncremental(candidate: SessionCandidate, dataSource: AgentHistoryDataSource, baseline: ResumableBaseline, options?: ParseSessionOptions) {
      return parseIncrementalCodebuddyStyle(agent, deps.parserVersion, candidate, dataSource, baseline, deps.titleOf, options)
    },

    async parseSession(candidate: SessionCandidate, dataSource: AgentHistoryDataSource, options?: ParseSessionOptions): Promise<AgentHistorySession> {
      const accumulator = createSessionAccumulator({
        previewMessageCount: AGENT_HISTORY_LIMITS.previewMessageCount,
        previewTextMaxLength: AGENT_HISTORY_LIMITS.previewTextMaxLength,
      })
      let sessionId: string | null = null
      let cwd: string | null = null
      let summaryTitle: string | null = null
      let firstUserText: string | null = null

      for await (const line of readJsonlLines(dataSource, candidate.filePath, options?.signal)) {
        const row = parseJsonLine<CodebuddyRow>(line)
        if (!row || typeof row.type !== 'string') continue
        if (row.type === 'message') {
          const text = appendConfiguredAgentHistoryAttachments(row) + extractText(row)
          // 整段系统注入（环境说明/时间/任务回执/错误重试）归系统卡；夹着 <user_query> 的仍算用户消息。
          const role = row.role === 'assistant' ? 'assistant' : isSystemInjectedText(text) ? 'system' : 'user'
          accumulator.touch(row.timestamp)
          if (text) {
            accumulator.addMessage({ role, text, timestamp: row.timestamp })
            // 标题只取真人说的话：附件标签会整行占满标题，注入头（system-reminder/时间）也不是诉求。
            if (role === 'user' && firstUserText === null) firstUserText = extractUserQueryText(extractText(row) || text)
          }
          if (typeof row.sessionId === 'string' && row.sessionId) sessionId = row.sessionId
          if (typeof row.cwd === 'string' && row.cwd) cwd = row.cwd
        } else if (summaryTitle === null) {
          const value = deps.titleOf(row)
          if (value) summaryTitle = value
        }
        // Other row types (file-history-snapshot, …) are skipped by whitelist.
      }

      const summary = accumulator.summary()
      const title = summaryTitle ?? (firstUserText ? truncateTitle(firstUserText) : null)
      return {
        sessionKey: createSessionKey({ agent, namespaceId: dataSource.namespaceId, filePath: identityForNamespace(dataSource.namespaceId, candidate.filePath), nativeSessionId: sessionId }),
        agent,
        updatedAt: summary.updatedAt ?? new Date(candidate.mtimeMs).toISOString(),
        sessionId,
        title,
        cwd,
        branch: null,
        model: null,
        createdAt: summary.createdAt,
        messageCount: summary.messageCount,
        previewMessages: summary.previewMessages,
        source: {
          filePath: candidate.filePath,
          mtimeMs: candidate.mtimeMs,
          sizeBytes: candidate.sizeBytes,
          parserVersion: deps.parserVersion,
        },
      }
    },
  }
}

/** codebuddy：type='summary' 行的 summary / title 字段。 */
function readCodebuddyTitle(row: CodebuddyRow): string | null {
  if (row.type !== 'summary') return null
  const value = typeof row.summary === 'string' ? row.summary : typeof row.title === 'string' ? row.title : null
  return value && value.trim() ? value.trim() : null
}

/** WSL sources resolve the distro default-user home; local falls back to the injected Windows home. */
async function resolveHomeBase(dataSource: AgentHistoryDataSource, fallbackGetHomeDir: () => string, homeDirName: string): Promise<string> {
  if (dataSource.homeDir) {
    const home = await dataSource.homeDir()
    if (home === null) throw new AgentHistoryFileError('SOURCE_UNAVAILABLE', `${homeDirName} projects root not found: wsl home unresolvable`)
    return home
  }
  return fallbackGetHomeDir()
}

function toCandidate(agent: CodebuddyStyleAgent, file: { filePath: string; mtimeMs: number; sizeBytes: number }): SessionCandidate {
  return { agent, filePath: file.filePath, mtimeMs: file.mtimeMs, sizeBytes: file.sizeBytes }
}

function extractText(row: CodebuddyRow): string {
  if (!Array.isArray(row.content)) return ''
  return row.content
    .filter((block) => (block?.type === 'input_text' || block?.type === 'output_text') && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
    .trim()
}

function truncateTitle(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  return trimmed.length > TITLE_MAX_LENGTH ? `${trimmed.slice(0, TITLE_MAX_LENGTH)}…` : trimmed
}

/**
 * Verified incremental continuation for codebuddy-style JSONL. Derived-field rules
 * match the full parse: title keeps the baseline (and adopts a title row that
 * only arrives later when the baseline had none); cwd/sessionId re-apply
 * last-value-wins on new rows.
 */
async function parseIncrementalCodebuddyStyle(agent: CodebuddyStyleAgent, parserVersion: number, candidate: SessionCandidate, dataSource: AgentHistoryDataSource, baseline: ResumableBaseline, titleOf: (row: CodebuddyRow) => string | null, options?: ParseSessionOptions) {
  try {
    if (candidate.sizeBytes < baseline.byteOffset || baseline.byteOffset <= 0) return null
    const committed = await dataSource.readRange(candidate.filePath, 0, baseline.byteOffset, options?.signal)
    if (hashBuffer(committed) !== baseline.prefixHash) return null
    if (committed[committed.length - 1] !== 0x0a) return null
    const tail = await dataSource.readRange(candidate.filePath, baseline.byteOffset, candidate.sizeBytes - baseline.byteOffset, options?.signal)
    const { lines, consumedBytes } = splitCompleteLines(tail)

    const accumulator = createResumableAccumulator(baseline.session, {
      previewMessageCount: AGENT_HISTORY_LIMITS.previewMessageCount,
      previewTextMaxLength: AGENT_HISTORY_LIMITS.previewTextMaxLength,
    })
    let cwd = baseline.session.cwd
    let sessionId = baseline.session.sessionId
    let title = baseline.session.title
    let fallbackTitle: string | null = null
    for (const line of lines) {
      const row = parseJsonLine<CodebuddyRow>(line)
      if (!row || typeof row.type !== 'string') continue
      if (row.type === 'message') {
        const text = appendConfiguredAgentHistoryAttachments(row) + extractText(row)
        const role = row.role === 'assistant' ? 'assistant' : isSystemInjectedText(text) ? 'system' : 'user'
        accumulator.touch(row.timestamp)
        if (text) accumulator.addMessage({ role, text, timestamp: row.timestamp })
        // 基线没标题（首屏只有非消息行）时，续读也要能按全量解析的规矩兜底出标题。
        if (title === null && fallbackTitle === null && role === 'user') fallbackTitle = truncateTitle(extractUserQueryText(extractText(row) || text))
        if (typeof row.sessionId === 'string' && row.sessionId) sessionId = row.sessionId
        if (typeof row.cwd === 'string' && row.cwd) cwd = row.cwd
      } else if (title === null) {
        // 标题行只在基线还没有任何标题时补位；已有的标题（含首条 prompt 兜底）留给标题行覆盖。
        const value = titleOf(row)
        if (value) title = value
      }
    }
    title = title ?? fallbackTitle

    const newOffset = baseline.byteOffset + consumedBytes
    const newPrefix = Buffer.concat([committed, tail.subarray(0, consumedBytes)])
    const summary = accumulator.summary()
    const session: AgentHistorySession = {
      sessionKey: baseline.session.sessionKey,
      agent,
      updatedAt: summary.updatedAt ?? new Date(candidate.mtimeMs).toISOString(),
      sessionId,
      title,
      cwd,
      branch: baseline.session.branch,
      model: baseline.session.model,
      createdAt: summary.createdAt,
      messageCount: summary.messageCount,
      previewMessages: summary.previewMessages,
      source: {
        filePath: candidate.filePath,
        mtimeMs: candidate.mtimeMs,
        sizeBytes: candidate.sizeBytes,
        parserVersion,
        byteOffset: newOffset,
      },
    }
    return { session, byteOffset: newOffset, prefixHash: hashBuffer(newPrefix) }
  } catch {
    return null
  }
}
