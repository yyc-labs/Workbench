import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN } from '../../../../shared/localAgent/types'
import { resolveFileAccess } from '../file-access'
import { resolveReadableFilePath } from '../file-ops'
import { imageFormatFromPath, inspectImageHeader, MAX_SOURCE_IMAGE_BYTES, MAX_SOURCE_IMAGE_PIXELS, mimeTypeForImageFormat } from '../image-format'
import { AgentToolError, isAgentSelfPath } from '../path-utils'
import type { LocalAgentAppToolResult } from '../protocol'
import type { BuiltinToolResult } from './file-tools'

/** 默认每 run 注入图片上限（重复读取不计数）；设置可覆盖。 */
export const MAX_IMAGES_PER_RUN = DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN
/** 单张图片计入字节预算的估值：1568px 截图通常 0.3–0.8MB，按 2MB 留余量。 */
export const IMAGE_BYTES_PER_IMAGE = 2 * 1024 * 1024
/** 单次请求的图片字节预算下限：只允许 1–2 张时也留够空间。 */
export const MIN_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024
/** 单次请求体里图片字节预算的绝对上限：上游网关对 POST body 普遍有硬限，这是最后一个硬闸。 */
export const MAX_IMAGE_TOTAL_BYTES = 64 * 1024 * 1024

/**
 * 字节预算随张数上限缩放：张数上限越大给得越多，100 张（或 0 = 不限张数）落在 64MB 绝对上限。
 *
 * 管的是「单次请求体里还带着多少图」：交接式压缩（历史全丢）成功后 loop 会把 usedBytes 归零，
 * 所以压缩过的长会话不会被早就丢掉的老图卡住；张数上限仍按 run 累计（防递归派子代理看图）。
 */
export function resolveImageTotalBytes(maxImagesPerRun: number): number {
  const images = Number.isFinite(maxImagesPerRun) ? Math.max(0, Math.trunc(maxImagesPerRun)) : 0
  const requested = images > 0 ? images * IMAGE_BYTES_PER_IMAGE : MAX_IMAGE_TOTAL_BYTES
  return Math.min(MAX_IMAGE_TOTAL_BYTES, Math.max(MIN_IMAGE_TOTAL_BYTES, requested))
}

/** 浏览器截图独立预算：每轮最多 8 张、共 8MB（不占 read_image 的张数额度）。 */
export const MAX_BROWSER_SCREENSHOTS_PER_RUN = 8
export const MAX_BROWSER_SCREENSHOT_BYTES = 8 * 1024 * 1024

/**
 * 图片额度账本：同一 run 树（主 Agent + 它派生的所有子代理）共享同一份可变计数。
 * 子代理因此不会凭空多出额度——否则「额度用尽就委派子代理看图」会一路递归下去。
 */
export interface AgentImageBudget {
  usedCount: number
  usedBytes: number
  /** 浏览器截图张数（独立于 read_image 的额度）。 */
  screenshotCount: number
  /** 浏览器截图字节数。 */
  screenshotBytes: number
}

export function createAgentImageBudget(usedCount = 0, usedBytes = 0): AgentImageBudget {
  return { usedCount, usedBytes, screenshotCount: 0, screenshotBytes: 0 }
}

export interface AgentImageAccess {
  /** 已注入且“现在还在上下文里”的图片内容 sha256（含用户本次消息附带的图片）；各 loop 各自维护。 */
  injectedHashes: Set<string>
  /**
   * 曾经注入过、但被上下文压缩（交接摘要整段丢掉历史）带走的 sha256。
   * 这些图再读只回“曾被压缩掉、不重复注入”，不会谎报“还在对话里”。
   */
  droppedHashes?: Set<string>
  /** 共享额度账本：跨主 Agent 与子代理。 */
  budget: AgentImageBudget
  /** 当前上限（可在运行中热更新）；缺省用 MAX_IMAGES_PER_RUN。 */
  getMaxImagesPerRun?: () => number
  supportsVision: boolean
  /** 把处理后的图片落盘到会话附件目录，返回绝对路径。 */
  save: (input: { id: string; mimeType: string; dataUrl: string }) => Promise<string>
}

export interface AgentImageToolContext {
  readableAbsolutePaths: readonly string[]
  /** 本应用 local-agent 存储根目录：可读。 */
  localAgentStorageDir?: string
  callAppTool: (name: string, args: Record<string, unknown>) => Promise<LocalAgentAppToolResult>
  imageAccess: AgentImageAccess
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export async function readImage(projectPath: string, args: Record<string, unknown>, context: AgentImageToolContext): Promise<BuiltinToolResult> {
  const access = context.imageAccess
  if (!access.supportsVision) {
    throw new AgentToolError('REJECTED', 'the current model has no vision support; tell the user to switch models or attach the image to the message instead')
  }
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  // 项目根（`.`, `./` 等）必然是目录，不是「没给 path」。
  if (isAgentSelfPath(rawPath)) throw new AgentToolError('FILE_ERROR', `${rawPath} is a directory; use list_files to list it`)
  let absolute: string
  let label: string
  if (path.isAbsolute(rawPath)) {
    // 与文本读取同一套范围：项目、用户主目录、本轮附件（绝对路径一律按 realpath 校验）。
    const access = await resolveFileAccess(rawPath, 'read', {
      projectPath,
      localAgentStorageDir: context.localAgentStorageDir,
      attachmentPaths: context.readableAbsolutePaths,
    })
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') throw new AgentToolError('PATH_DENIED', 'reading outside the project and home directory is not allowed')
    absolute = access.target
    label = access.displayPath
  } else {
    const resolved = await resolveReadableFilePath(projectPath, rawPath, [])
    absolute = resolved.absolute
    label = resolved.label
  }
  const extensionFormat = imageFormatFromPath(absolute)
  if (!extensionFormat) throw new AgentToolError('UNSUPPORTED_FILE', 'read_image supports only PNG and JPEG files')

  let stat
  try {
    stat = await fs.stat(absolute)
  } catch (error) {
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  if (!stat.isFile()) throw new AgentToolError('INVALID_ARGS', stat.isDirectory() ? `${label} is a directory; use list_files to list it` : `${label} is not a regular file`)
  if (stat.size > MAX_SOURCE_IMAGE_BYTES) throw new AgentToolError('TOO_LARGE', `${label} is larger than ${Math.round(MAX_SOURCE_IMAGE_BYTES / (1024 * 1024))}MB`)

  const buffer = await fs.readFile(absolute)
  const header = inspectImageHeader(buffer)
  if (!header) throw new AgentToolError('UNSUPPORTED_FILE', `${label} is not a valid PNG/JPEG file`)
  if (header.format !== extensionFormat) throw new AgentToolError('UNSUPPORTED_FILE', `${label} extension does not match its content`)
  if (header.width * header.height > MAX_SOURCE_IMAGE_PIXELS) throw new AgentToolError('TOO_LARGE', `${label} is larger than ${MAX_SOURCE_IMAGE_PIXELS} pixels`)

  const contentHash = sha256(buffer)
  const stillInContext = access.injectedHashes.has(contentHash)
  // 压缩把历史整段丢掉了：图确实不在上下文里了，但不能因此谎报“还在对话里”，也不能重复注入。
  const droppedByCompaction = !stillInContext && (access.droppedHashes?.has(contentHash) ?? false)
  if (stillInContext || droppedByCompaction) {
    return {
      ok: true,
      summary: stillInContext ? `${label} is already in the conversation` : `${label} was dropped by context compaction; not re-injected`,
      detail: stillInContext
        ? `${label}\nThis image was already read or attached, so it is not added again.`
        : `${label}\nThis image was read earlier in this run, but context compaction removed it from the conversation. It is not re-injected to save context — ask the user to attach it again if you still need to look at it.`,
      data: { ok: true, path: label, duplicate: true, inContext: stillInContext },
    }
  }
  const maxImagesPerRun = access.getMaxImagesPerRun?.() ?? MAX_IMAGES_PER_RUN
  // 0 = 不限张数：同时只剩下面的字节预算兜底。
  const countLimited = maxImagesPerRun > 0
  if (countLimited && access.budget.usedCount >= maxImagesPerRun) {
    throw new AgentToolError('REJECTED', `image budget reached (${maxImagesPerRun} per run, shared with sub-agents); do not delegate the remaining images to a sub-agent — ask the user to attach them to a message instead`, { budget: 'image', used: access.budget.usedCount, max: maxImagesPerRun })
  }

  const result = await context.callAppTool('app_read_image', { path: absolute, allowedAbsolutePaths: [...context.readableAbsolutePaths] })
  if (!result.ok) throw new AgentToolError('FILE_ERROR', result.error ?? result.summary)
  const data = (result.data ?? {}) as { dataUrl?: unknown; mimeType?: unknown; bytes?: unknown; width?: unknown; height?: unknown }
  if (typeof data.dataUrl !== 'string' || typeof data.mimeType !== 'string' || typeof data.bytes !== 'number' || typeof data.width !== 'number' || typeof data.height !== 'number') {
    throw new AgentToolError('FILE_ERROR', 'image processing returned an unexpected result')
  }
  const totalBytesBudget = resolveImageTotalBytes(maxImagesPerRun)
  if (access.budget.usedBytes + data.bytes > totalBytesBudget) {
    throw new AgentToolError('REJECTED', `image size budget reached (images already in the context take ${Math.round(totalBytesBudget / (1024 * 1024))}MB of one request); ask the user to attach the remaining images to a message instead`, {
      budget: 'image',
      usedBytes: access.budget.usedBytes,
      maxBytes: totalBytesBudget,
    })
  }
  const imagePath = await access.save({ id: `img-${contentHash.slice(0, 16)}`, mimeType: data.mimeType, dataUrl: data.dataUrl })
  access.injectedHashes.add(contentHash)
  access.budget.usedCount += 1
  access.budget.usedBytes += data.bytes

  const mimeType = data.mimeType || mimeTypeForImageFormat(header.format)
  return {
    ok: true,
    summary: `Read image ${label} (${data.width}×${data.height})`,
    detail: `${label}\n${data.width}×${data.height} · ${Math.max(1, Math.round(data.bytes / 1024))}KB · images ${access.budget.usedCount}/${countLimited ? maxImagesPerRun : 'unlimited'}`,
    data: { ok: true, path: label, width: data.width, height: data.height, mimeType },
    image: { path: imagePath, label, mimeType, width: data.width, height: data.height, sha256: contentHash },
  }
}
