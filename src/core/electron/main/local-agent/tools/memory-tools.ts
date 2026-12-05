import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ApprovalQuestion } from '../../../../shared/approval/types'
import { buildEmptyMemoryDocument, MEMORY_DIR_IGNORE_CONTENT, MEMORY_DIR_IGNORE_FILE_NAME, MEMORY_DIR_NAME, parseMemoryDocument, projectMemoryFilePath, upsertMemoryEntry, userMemoryFilePath, validateMemoryEntry } from '../../../../shared/localAgent/memory'
import type { LocalAgentChangeScope } from '../../../../shared/localAgent/types'
import { RUN_TASK_CONFIG_DIR_NAME } from '../../../../shared/runTasks'
import { AgentToolError } from '../path-utils'
import type { LocalAgentAskUserOutcome } from '../protocol'
import type { BuiltinToolResult } from './file-tools'

/**
 * `memory_save`：把一条长期事实写进记忆。
 *
 * 存在的理由不是「存储」，而是三件文件工具做不到的事：
 * 1. 一次调用完成「有则就地改、无则追加」（文件工具要 read→patch 两步，还得先判断文件在不在）；
 * 2. 写入前过三道闸（形状/无代码块/不写密钥）；
 * 3. 用户记忆必须先经用户确认——否则一条错的全局偏好会静默影响所有项目。
 */

export interface MemoryToolContext {
  projectPath: string
  askUser: (input: { questions: ApprovalQuestion[] }) => Promise<LocalAgentAskUserOutcome | null>
  /** 测试与宿主可覆盖家目录；默认与记忆段一致（os.homedir()）。 */
  homeDir?: string
  /** 写前备份：记忆文件落盘前先入改动列表，用户可撤销。 */
  prepareWrite?: (input: { path: string; scope: LocalAgentChangeScope; backupContent: string | null }) => Promise<number>
}

/** 确认项用固定文案，避免本地化变化让「已批准」的判定失效。 */
const USER_MEMORY_APPROVE = '写入用户记忆'
const USER_MEMORY_DECLINE = '不写入'

/** 项目记忆目录：顺手建出 `.gitignore`，否则记忆会被提交进仓库。 */
async function ensureProjectMemoryDir(projectPath: string): Promise<void> {
  const dir = path.join(projectPath, RUN_TASK_CONFIG_DIR_NAME, MEMORY_DIR_NAME)
  await fs.mkdir(dir, { recursive: true })
  try {
    // wx：已存在就保持不动（用户可能自己改过规则）。
    await fs.writeFile(path.join(dir, MEMORY_DIR_IGNORE_FILE_NAME), MEMORY_DIR_IGNORE_CONTENT, { encoding: 'utf8', flag: 'wx' })
  } catch {
    // ignore
  }
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** 先写临时文件再 rename：中途失败不会留下半条记忆。 */
async function writeAtomic(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.tmp`
  try {
    await fs.writeFile(temp, content, 'utf8')
    await fs.rename(temp, filePath)
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function memorySaveTool(args: Record<string, unknown>, context: MemoryToolContext): Promise<BuiltinToolResult> {
  const scopeArg = typeof args.scope === 'string' ? args.scope.trim() : ''
  if (scopeArg !== 'project' && scopeArg !== 'user') throw new AgentToolError('INVALID_ARGS', 'scope must be "project" or "user"')
  const scope: 'project' | 'user' = scopeArg

  const validation = validateMemoryEntry({
    title: typeof args.title === 'string' ? args.title : '',
    ...(typeof args.body === 'string' ? { body: args.body } : {}),
  })
  if (!validation.ok) throw new AgentToolError('INVALID_ARGS', validation.error)

  const homeDir = context.homeDir ?? os.homedir()
  const filePath = scope === 'project' ? projectMemoryFilePath(context.projectPath) : userMemoryFilePath(homeDir)

  if (scope === 'user') {
    // 用户记忆影响所有项目：必须由人点头。带上内容，让确认是有依据的。
    const preview = validation.body ? `${validation.title}\n${validation.body}` : validation.title
    const outcome = await context.askUser({
      questions: [
        {
          question: `把下面这条写进用户记忆吗？它对所有项目生效。\n\n${preview}`,
          options: [USER_MEMORY_APPROVE, USER_MEMORY_DECLINE],
        },
      ],
    })
    if (outcome?.answers[0]?.[0] !== USER_MEMORY_APPROVE) {
      return {
        ok: true,
        summary: 'user memory write was declined',
        detail: '用户没有批准写入用户记忆，这条没有落盘。可以改写成项目记忆，或先与用户确认措辞。',
        data: { ok: false, reason: 'not-approved', scope },
      }
    }
  } else {
    await ensureProjectMemoryDir(context.projectPath)
  }

  const existing = await readIfExists(filePath)
  const { markdown, updated } = upsertMemoryEntry(existing ?? buildEmptyMemoryDocument(scope), { title: validation.title, body: validation.body })

  // 内容没变就不写盘：避免为一条重复记忆造出无意义的改动记录。
  if (existing === markdown) {
    return {
      ok: true,
      summary: `Memory already up to date: ${validation.title}`,
      detail: `${scope === 'project' ? '项目记忆' : '用户记忆'}里已经是这个内容，没有重写。`,
      data: { ok: true, scope, path: filePath, updated: true, unchanged: true, entries: parseMemoryDocument(markdown).length },
    }
  }

  // 用户记忆在项目外，但它的路径是本应用固定的自有位置，内容也已由用户逐字确认，
  // 因此不再叠加一层 requestFileWrite 路径审批（那只会变成第二次无信息量的弹窗）。
  const changeScope: LocalAgentChangeScope = scope === 'project' ? 'project' : 'absolute'
  const backupPath = scope === 'project' ? path.relative(context.projectPath, filePath) : filePath
  // 文件不存在时备份记为 null（新建），而不是把模板当旧内容。
  const seq = context.prepareWrite ? await context.prepareWrite({ path: backupPath, scope: changeScope, backupContent: existing }) : 0
  await writeAtomic(filePath, markdown)
  const entries = parseMemoryDocument(markdown).length

  return {
    ok: true,
    summary: `${updated ? 'Updated' : 'Saved'} ${scope} memory: ${validation.title}`,
    detail: `${scope === 'project' ? '项目记忆' : '用户记忆'}（现有 ${entries} 条）：${filePath}`,
    data: { ok: true, scope, path: filePath, updated, entries, seq },
  }
}
