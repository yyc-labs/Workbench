import { spawn } from 'child_process'
import { resolveWslVsCodeTarget } from '../shell/openers'
import { toHostAccessiblePath } from '../host-path'
import { wslBridge } from '../wsl-bridge'
import { resolveSystemToolCommand } from '../system-tools/system-tool-resolver'
import { DEFAULT_GIT_COMMAND_TIMEOUT_MS } from '../git/git-command'
import type { StoragePlan, StoragePlanInput } from './capture-service'
import { createTextPatch, applyTextPatch } from './delta'
import { sha256Hex, type ObjectStore } from './object-store'

/**
 * Git 基线读取（P2）。
 *
 * 不复用 `runGitCommand`：它经 StringDecoder 做 UTF-8 解码并允许截断，
 * `readGitBlobSide` 还额外 `--textconv` + 剥 `\r`，两条路都拿不回原始字节，
 * 而 delta 的基线必须与快照正文逐字节一致才能重放。这里只跑 `cat-file`/`rev-parse`
 * 这类只读命令，绝不执行 add / commit / checkout / apply / stash。
 */

const HEAD_LOOKUP_TIMEOUT_MS = 5_000
const BLOB_READ_TIMEOUT_MS = 15_000
const DEFAULT_BLOB_LIMIT_BYTES = 4 * 1024 * 1024

export type GitHeadBlob = {
  commit: string
  blobOid: string
  content: Buffer
}

export type GitBaselineReader = {
  readHeadBlob: (projectPath: string, relativePath: string) => Promise<GitHeadBlob | null>
}

function runGitBuffer(cwd: string, args: string[], deps: { getDefaultWslDistro: () => string; timeoutMs: number; maxBytes: number }): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const defaultDistro = deps.getDefaultWslDistro() || 'Ubuntu'
    const wslTarget = process.platform === 'win32' ? resolveWslVsCodeTarget(cwd, defaultDistro) : null
    const useWslGit = Boolean(wslTarget && wslBridge.isAvailable())
    const hostCwd = process.platform === 'win32' ? toHostAccessiblePath(cwd, defaultDistro) : cwd

    let child: ReturnType<typeof spawn>
    try {
      child = useWslGit ? spawn('wsl.exe', ['-d', wslTarget!.distro, '--cd', wslTarget!.linuxPath, 'git', ...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(resolveSystemToolCommand('git'), args, { cwd: hostCwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolve(null)
      return
    }

    const chunks: Buffer[] = []
    let received = 0
    let settled = false
    const finish = (value: Buffer | null) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve(value)
    }
    const timeout = setTimeout(() => {
      finish(null)
      child.kill('SIGKILL')
    }, deps.timeoutMs)

    child.stdout?.on('data', (buf: Buffer) => {
      if (settled) return
      received += buf.length
      if (received > deps.maxBytes) {
        finish(null)
        child.kill('SIGKILL')
        return
      }
      chunks.push(buf)
    })
    child.stderr?.resume()
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (code !== 0) finish(null)
      else finish(Buffer.concat(chunks))
    })
  })
}

export function createGitBaselineReader(deps: { getDefaultWslDistro: () => string; blobLimitBytes?: number }): GitBaselineReader {
  const maxBytes = deps.blobLimitBytes ?? DEFAULT_BLOB_LIMIT_BYTES

  async function readHeadText(projectPath: string, args: string[]): Promise<string | null> {
    const buffer = await runGitBuffer(projectPath, args, { getDefaultWslDistro: deps.getDefaultWslDistro, timeoutMs: HEAD_LOOKUP_TIMEOUT_MS, maxBytes: 64 * 1024 })
    if (!buffer) return null
    const text = buffer.toString('utf-8').replace(/\r/g, '').trim()
    return text || null
  }

  return {
    readHeadBlob: async (projectPath, relativePath) => {
      const commit = await readHeadText(projectPath, ['rev-parse', 'HEAD'])
      if (!commit || !/^[0-9a-f]{7,40}$/.test(commit)) return null
      // `./` 前缀让路径相对当前目录解析：项目根在仓库子目录时也能命中。
      const scopedPath = `./${relativePath.replace(/\\/g, '/')}`
      const blobOid = await readHeadText(projectPath, ['rev-parse', '--revs-only', `HEAD:${scopedPath}`])
      if (!blobOid || !/^[0-9a-f]{40}$/.test(blobOid)) return null
      const content = await runGitBuffer(projectPath, ['cat-file', 'blob', blobOid], { getDefaultWslDistro: deps.getDefaultWslDistro, timeoutMs: BLOB_READ_TIMEOUT_MS, maxBytes })
      if (!content) return null
      return { commit, blobOid, content }
    },
  }
}

export type GitBaselinePlannerDependencies = {
  reader: GitBaselineReader
  objects: ObjectStore
  /** 与 delta 模块同源：超过这个行数差异直接退化成整文件快照。 */
  maxPatchLines?: number
}

/**
 * 策略表：HEAD 里有这个文件 → 存 base 对象 + patch 对象（delta）；
 * patch 反而更大、重放校验不等、或 git 不可用 → 存整文件对象（blob）。
 * 两条路径产出的正文 SHA-256 必须一致，否则宁可用 blob。
 */
export function createGitBaselinePlanner(deps: GitBaselinePlannerDependencies): (input: StoragePlanInput) => Promise<StoragePlan | null> {
  const writeBlobPlan = async (input: StoragePlanInput, baseline: GitHeadBlob | null): Promise<StoragePlan | null> => {
    const written = await deps.objects.writeObject(input.projectId, input.content)
    if (!written) return null
    return {
      storageType: 'blob',
      objectHash: written.hash,
      sourceCommit: baseline?.commit,
      sourceBlobOid: baseline?.blobOid,
      baselineKind: baseline ? 'git-head' : 'none',
    }
  }

  return async (input) => {
    const baseline = await deps.reader.readHeadBlob(input.projectPath, input.relativePath)
    if (!baseline) return writeBlobPlan(input, null)

    const currentText = input.content.toString('utf-8')
    const baseText = baseline.content.toString('utf-8')
    const patch = createTextPatch(baseText, currentText, {
      baseHash: sha256Hex(baseline.content),
      ...(deps.maxPatchLines ? { maxLines: deps.maxPatchLines } : {}),
    })
    if (!patch) return writeBlobPlan(input, baseline)

    // 重放一次并逐字节核对：delta 只有在能精确还原抓取内容时才值得存。
    const rebuilt = applyTextPatch(baseText, patch, sha256Hex(baseline.content))
    if (rebuilt === null || Buffer.byteLength(rebuilt, 'utf-8') !== input.content.length || sha256Hex(Buffer.from(rebuilt, 'utf-8')) !== sha256Hex(input.content)) {
      return writeBlobPlan(input, baseline)
    }

    const baseObject = await deps.objects.writeObject(input.projectId, baseline.content)
    const patchObject = await deps.objects.writeObject(input.projectId, patch)
    if (!baseObject || !patchObject) return writeBlobPlan(input, baseline)

    return {
      storageType: 'delta',
      baseHash: baseObject.hash,
      patchHash: patchObject.hash,
      sourceCommit: baseline.commit,
      sourceBlobOid: baseline.blobOid,
      baselineKind: 'git-head',
    }
  }
}
