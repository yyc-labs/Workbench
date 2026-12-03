import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 文件工具的可达范围判定：项目+用户主目录+附件可读写；其余写需审批；.git 与 Agent 存储另有硬规则。 */
export type FileAccessMode = 'read' | 'write'
export type FileAccessScope = 'project' | 'absolute'

export type FileAccessResolution = { kind: 'allow'; scope: FileAccessScope; target: string; displayPath: string } | { kind: 'approval'; target: string; displayPath: string } | { kind: 'deny'; reason: string }

export interface FileAccessInput {
  projectPath: string
  /** 本应用 local-agent 存储根目录：始终只读，避免日志/备份本体被写坏。 */
  localAgentStorageDir?: string
  /** 用户本轮消息明确附带的项目外文件：读写都放行。 */
  attachmentPaths?: readonly string[]
}

const GIT_WRITABLE_FILES = new Set(['config', 'description'])

/** `.git` 内部只放行 hooks/**、info/**、config、description；其余（含不可变对象库）一律拒绝。 */
export function gitWriteAllowed(segmentsAfterGit: readonly string[]): boolean {
  const first = (segmentsAfterGit[0] ?? '').toLowerCase()
  if (!first) return false
  if (first === 'hooks' || first === 'info') return true
  return segmentsAfterGit.length === 1 && GIT_WRITABLE_FILES.has(first)
}

function normalizePath(value: string): string {
  const resolved = path.resolve(value)
  const slashed = resolved.replace(/\\/g, '/')
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed
}

function within(root: string, target: string): boolean {
  const normalizedRoot = normalizePath(root)
  const normalizedTarget = normalizePath(target)
  if (normalizedTarget === normalizedRoot) return true
  return normalizedTarget.startsWith(normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`)
}

/** 用户主目录：Windows 当前用户 home，或 WSL 发行版里的 /home/*。 */
export function isUserHomePath(target: string): boolean {
  if (within(os.homedir(), target)) return true
  return /^\/\/wsl(?:\.localhost|\$)\/[^/]+\/home(?:\/|$)/i.test(normalizePath(target))
}

/** 解析真实写入目标：已存在走 realpath（防符号链接逃逸），新建则落到父目录真实路径下。 */
async function resolveTarget(rawPath: string): Promise<string> {
  const resolved = path.resolve(rawPath)
  try {
    return await fs.realpath(resolved)
  } catch {
    const parent = path.dirname(resolved)
    let realParent = parent
    try {
      realParent = await fs.realpath(parent)
    } catch {
      // 父目录尚不存在：保留解析后的路径，创建时再由工具层建目录。
    }
    return path.join(realParent, path.basename(resolved))
  }
}

/**
 * 判定一个绝对路径能否按 mode 访问。返回的 target 是真实路径，调用方应使用它落盘/读取。
 * 调用方只对 absolute 路径调用本函数；项目内相对路径仍走原有 root 校验。
 */
export async function resolveFileAccess(rawPath: string, mode: FileAccessMode, input: FileAccessInput): Promise<FileAccessResolution> {
  const target = await resolveTarget(rawPath)
  const displayPath = target

  // .git 内部：读放行（二进制内容由文本检测兜底），写只允许白名单。
  const normalizedTarget = normalizePath(target)
  const targetSegments = normalizedTarget.split('/')
  const gitIndex = targetSegments.indexOf('.git')
  if (mode === 'write' && gitIndex >= 0) {
    const after = targetSegments.slice(gitIndex + 1)
    if (!gitWriteAllowed(after)) {
      return { kind: 'deny', reason: 'writing inside .git is limited to hooks/, info/, config and description' }
    }
  }

  if (within(input.projectPath, target)) return { kind: 'allow', scope: 'project', target, displayPath }
  if (input.localAgentStorageDir && within(input.localAgentStorageDir, target)) {
    if (mode === 'write') return { kind: 'deny', reason: 'the agent storage directory is read-only for file tools' }
    return { kind: 'allow', scope: 'absolute', target, displayPath }
  }
  if (isUserHomePath(target)) return { kind: 'allow', scope: 'absolute', target, displayPath }
  const attachments = input.attachmentPaths ?? []
  if (attachments.some((item) => normalizePath(item) === normalizePath(target))) {
    return { kind: 'allow', scope: 'absolute', target, displayPath }
  }
  if (mode === 'write') return { kind: 'approval', target, displayPath }
  return { kind: 'deny', reason: 'reading is limited to the project, the home directory, and files attached to this message' }
}
