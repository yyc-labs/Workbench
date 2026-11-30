import { createHash } from 'node:crypto'
import type { FsBridge } from '../../infrastructure/environment/environment'
import { expandManifestFiles, type SkillManifestEntry } from '../../shared/agentSkillManifest'
import { LEDGER_DIR_NAME, LEDGER_FILE_NAME, parseSkillLedger, type SkillFileComparison, type SkillLedger } from './installer-state'

/**
 * Installer 事务工具（docs/todo/22 §6.6）：staging + journal + 同 fs 原子 rename。
 * 所有 fs 访问经注入的 FsBridge：source 永远是本进程文件系统（Workbench 安装目录），
 * target 是 EnvironmentAdapter 的 fs（可能是 Windows 进程写 WSL）。
 */

export interface SkillFilePlan {
  rel: string
  content: string
  sha256: string
  bytes: number
}

export function hashContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function joinPosix(base: string, rel: string): string {
  const trimmed = base.replace(/[\\/]+$/, '')
  return `${trimmed}/${rel.replace(/^\/+/, '')}`
}

export function ledgerDirOf(skillDir: string): string {
  return joinPosix(skillDir, LEDGER_DIR_NAME)
}

export function ledgerPathOf(skillDir: string): string {
  return joinPosix(ledgerDirOf(skillDir), LEDGER_FILE_NAME)
}

export async function readLedger(fs: FsBridge, skillDir: string): Promise<SkillLedger | null> {
  try {
    const raw = await fs.readFile(ledgerPathOf(skillDir))
    return parseSkillLedger(raw)
  } catch {
    return null
  }
}

export async function writeLedger(fs: FsBridge, skillDir: string, ledger: SkillLedger): Promise<void> {
  await fs.mkdir(ledgerDirOf(skillDir))
  await fs.writeFile(ledgerPathOf(skillDir), `${JSON.stringify(ledger, null, 2)}\n`)
}

/** 已安装内容 vs ledger 的文件集合比较（Changed/Missing/Extra），排除 ledger 目录自身。 */
export async function compareInstalledFiles(fs: FsBridge, skillDir: string, ledger: SkillLedger | null): Promise<SkillFileComparison | null> {
  if (!ledger) return null
  const actualFiles = (await fs.glob(skillDir)).filter((rel) => !rel.startsWith(`${LEDGER_DIR_NAME}/`))
  const ledgerPaths = new Set(ledger.files.map((file) => file.path))
  const changed: string[] = []
  const missing: string[] = []
  for (const file of ledger.files) {
    if (!actualFiles.includes(file.path)) {
      missing.push(file.path)
      continue
    }
    const actualHash = await fs.sha256(joinPosix(skillDir, file.path))
    if (actualHash !== file.sha256) changed.push(file.path)
  }
  const extra = actualFiles.filter((rel) => !ledgerPaths.has(rel))
  return { changed: changed.sort(), missing: missing.sort(), extra: extra.sort() }
}

// ---------- journal ----------

export interface JournalStep {
  id: string
  done: boolean
}

export interface InstallJournal {
  skillId: string
  createdAt: string
  targetDir: string
  oldDir: string | null
  steps: JournalStep[]
}

const JOURNAL_FILE_NAME = 'journal.json'
const STAGING_PREFIX = '.yworkbench-staging-'
const OLD_PREFIX = '.yworkbench-old-'
const BACKUP_SUFFIX = '.yworkbench-backup-'

export function stagingDirOf(agentSkillDir: string, skillId: string, stamp: string): string {
  return joinPosix(agentSkillDir, `${STAGING_PREFIX}${skillId}-${stamp}`)
}

export function oldDirOf(agentSkillDir: string, skillId: string, stamp: string): string {
  return joinPosix(agentSkillDir, `${OLD_PREFIX}${skillId}-${stamp}`)
}

export function backupDirOf(agentSkillDir: string, skillId: string, stamp: string): string {
  return joinPosix(agentSkillDir, `${skillId}${BACKUP_SUFFIX}${stamp}`)
}

export function timestampStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

async function writeJournal(fs: FsBridge, dir: string, journal: InstallJournal): Promise<void> {
  await fs.writeFile(joinPosix(dir, JOURNAL_FILE_NAME), `${JSON.stringify(journal, null, 2)}\n`)
}

/**
 * 半成品防护（§6.6）：进入任何动作前先扫 agent 技能目录的残留 journal。
 * - staging 残留（安装没完成）：目标目录存在旧版本时删 staging；目标缺失时把 old 恢复回去。
 * 返回处理说明供输出展示。
 */
export async function recoverStaleInstallJournals(fs: FsBridge, agentSkillDir: string): Promise<string[]> {
  const notices: string[] = []
  let entries
  try {
    entries = await fs.listDir(agentSkillDir)
  } catch {
    return notices
  }
  for (const entry of entries) {
    if (entry.kind !== 'dir' || !entry.name.startsWith(STAGING_PREFIX)) continue
    const stagingDir = joinPosix(agentSkillDir, entry.name)
    let journal: InstallJournal | null = null
    try {
      journal = JSON.parse(await fs.readFile(joinPosix(stagingDir, JOURNAL_FILE_NAME))) as InstallJournal
    } catch {
      journal = null
    }
    if (journal?.oldDir && !(await fs.exists(journal.targetDir)) && (await fs.exists(journal.oldDir))) {
      await fs.rename(journal.oldDir, journal.targetDir)
      notices.push(`restored ${journal.skillId} from interrupted install`)
    }
    await fs.removeTree(stagingDir)
    notices.push(`removed stale staging ${entry.name}`)
  }
  for (const entry of entries) {
    if (entry.kind !== 'dir' || !entry.name.startsWith(OLD_PREFIX)) continue
    await fs.removeTree(joinPosix(agentSkillDir, entry.name))
    notices.push(`removed leftover backup dir ${entry.name}`)
  }
  return notices
}

// ---------- 事务 ----------

export interface InstallTransactionInput {
  targetFs: FsBridge
  agentSkillDir: string
  skillId: string
  files: SkillFilePlan[]
  /** 完整 ledger（含最终 state=installed），staging 内先落 journal 再整体 rename。 */
  ledger: SkillLedger
  /** modified + update --force：旧目录整体 rename 为备份目录保留，不删除。 */
  keepBackup: boolean
  dryRun: boolean
}

export interface InstallTransactionResult {
  targetDir: string
  staged: number
  recoveryNotices: string[]
}

export async function runInstallTransaction(input: InstallTransactionInput): Promise<InstallTransactionResult> {
  const { targetFs: fs, agentSkillDir, skillId } = input
  const targetDir = joinPosix(agentSkillDir, skillId)
  const notices = await recoverStaleInstallJournals(fs, agentSkillDir)
  const stamp = timestampStamp(new Date())
  const stagingDir = stagingDirOf(agentSkillDir, skillId, stamp)
  const oldDir = oldDirOf(agentSkillDir, skillId, stamp)
  const backupDir = backupDirOf(agentSkillDir, skillId, stamp)

  if (input.dryRun) {
    return { targetDir, staged: input.files.length, recoveryNotices: notices }
  }

  await fs.mkdir(stagingDir)
  const journal: InstallJournal = {
    skillId,
    createdAt: new Date().toISOString(),
    targetDir,
    oldDir: (await fs.exists(targetDir)) ? oldDir : null,
    steps: [
      { id: 'write-files', done: false },
      { id: 'rename-old', done: false },
      { id: 'rename-in', done: false },
      { id: 'cleanup-old', done: false },
    ],
  }
  await writeJournal(fs, stagingDir, journal)

  for (const file of input.files) {
    const abs = joinPosix(stagingDir, file.rel)
    const dir = abs.slice(0, abs.lastIndexOf('/'))
    if (dir && dir !== stagingDir) await fs.mkdir(dir)
    await fs.writeFile(abs, file.content)
  }
  await writeLedger(fs, stagingDir, input.ledger)
  journal.steps[0].done = true
  await writeJournal(fs, stagingDir, journal)

  if (await fs.exists(targetDir)) {
    await fs.rename(targetDir, input.keepBackup ? backupDir : oldDir)
    if (input.keepBackup) journal.oldDir = null
    journal.steps[1].done = true
    await writeJournal(fs, stagingDir, journal)
  }

  try {
    await fs.rename(stagingDir, targetDir)
  } catch (error) {
    if (journal.oldDir && !(await fs.exists(targetDir)) && (await fs.exists(journal.oldDir))) {
      await fs.rename(journal.oldDir, targetDir)
    }
    throw error
  }

  if (journal.oldDir && (await fs.exists(journal.oldDir))) {
    await fs.removeTree(journal.oldDir)
  }
  // journal 随 staging 一起 rename 进了目标目录，装完必须清掉，否则永远算 extra。
  await fs.removeFile(joinPosix(targetDir, JOURNAL_FILE_NAME)).catch(() => undefined)
  return { targetDir, staged: input.files.length, recoveryNotices: notices }
}

/** uninstall 逐文件规则（§6.4）：受管理未修改删；修改过/extra 保留进 retained；缺失销账。 */
export interface UninstallResult {
  removed: string[]
  retained: string[]
  ledgerDeleted: boolean
  state: 'not_installed' | 'partial_uninstall'
}

export async function runUninstall(fs: FsBridge, skillDir: string, ledger: SkillLedger): Promise<UninstallResult> {
  const removed: string[] = []
  const retained: string[] = []
  const survivingFiles: SkillLedger['files'] = []
  for (const file of ledger.files) {
    const abs = joinPosix(skillDir, file.path)
    if (!(await fs.exists(abs))) continue
    const actual = await fs.sha256(abs)
    if (actual === file.sha256) {
      await fs.removeFile(abs)
      removed.push(file.path)
    } else {
      retained.push(file.path)
      survivingFiles.push(file)
    }
  }
  const extras = (await fs.glob(skillDir)).filter((rel) => !rel.startsWith(`${LEDGER_DIR_NAME}/`) && !ledger.files.some((file) => file.path === rel))
  retained.push(...extras)

  if (retained.length === 0) {
    await fs.removeTree(skillDir)
    return { removed, retained, ledgerDeleted: true, state: 'not_installed' }
  }
  const updated: SkillLedger = { ...ledger, state: 'partial_uninstall', retained: Array.from(new Set(retained)).sort(), files: survivingFiles, updatedAt: new Date().toISOString() }
  await writeLedger(fs, skillDir, updated)
  return { removed, retained: Array.from(new Set(retained)).sort(), ledgerDeleted: false, state: 'partial_uninstall' }
}

/** cleanup（partial_uninstall 残留）：删除残留清单内文件与 ledger，目录回到 not_installed。 */
export async function runCleanup(fs: FsBridge, skillDir: string, ledger: SkillLedger): Promise<string[]> {
  const cleaned: string[] = []
  for (const rel of ledger.retained) {
    if (await fs.exists(joinPosix(skillDir, rel))) {
      await fs.removeFile(joinPosix(skillDir, rel))
      cleaned.push(rel)
    }
  }
  await fs.removeTree(skillDir)
  return cleaned
}

/** 从 manifest 条目 + skills 根清单生成文件计划（内容经 sourceFs 读取）。 */
export async function buildSkillFilePlan(sourceFs: FsBridge, skillsRoot: string, entry: SkillManifestEntry): Promise<SkillFilePlan[]> {
  const available = await sourceFs.glob(skillsRoot)
  const matched = expandManifestFiles(entry, available)
  if (!matched.includes(entry.entry)) {
    throw new Error(`skill "${entry.id}" entry file missing from manifest expansion: ${entry.entry}`)
  }
  const files: SkillFilePlan[] = []
  for (const rel of matched) {
    const content = await sourceFs.readFile(joinPosix(skillsRoot, rel))
    const withoutRoot = rel.startsWith(`${entry.id}/`) ? rel.slice(entry.id.length + 1) : rel
    files.push({ rel: withoutRoot, content, sha256: hashContent(content), bytes: Buffer.byteLength(content, 'utf8') })
  }
  return files
}
