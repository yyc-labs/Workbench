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
/** 注入图片的输出字节总量上限：6 张大图也不至于把请求体撑爆。 */
export const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024
/** 浏览器截图独立预算：每轮最多 8 张、共 8MB（不占 read_image 的 6 张额度）。 */
export const MAX_BROWSER_SCREENSHOTS_PER_RUN = 8
export const MAX_BROWSER_SCREENSHOT_BYTES = 8 * 1024 * 1024

export interface AgentImageAccess {
  /** 已注入上下文的图片内容 sha256（含用户本次消息附带的图片）。 */
  injectedHashes: Set<string>
  usedCount: number
  usedBytes: number
  /** 当前上限（可在运行中热更新）；缺省用 MAX_IMAGES_PER_RUN。 */
  getMaxImagesPerRun?: () => number
  /** 浏览器截图预算（独立于 read_image 的张数/字节额度）。 */
  screenshotCount: number
  screenshotBytes: number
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
  if (access.injectedHashes.has(contentHash)) {
    return {
      ok: true,
      summary: `${label} is already in the conversation`,
      detail: `${label}\nThis image was already read or attached, so it is not added again.`,
      data: { ok: true, path: label, duplicate: true },
    }
  }
  const maxImagesPerRun = access.getMaxImagesPerRun?.() ?? MAX_IMAGES_PER_RUN
  if (access.usedCount >= maxImagesPerRun) {
    throw new AgentToolError('REJECTED', `image budget reached (${maxImagesPerRun} per run); ask the user to attach the remaining images to a message instead`)
  }

  const result = await context.callAppTool('app_read_image', { path: absolute, allowedAbsolutePaths: [...context.readableAbsolutePaths] })
  if (!result.ok) throw new AgentToolError('FILE_ERROR', result.error ?? result.summary)
  const data = (result.data ?? {}) as { dataUrl?: unknown; mimeType?: unknown; bytes?: unknown; width?: unknown; height?: unknown }
  if (typeof data.dataUrl !== 'string' || typeof data.mimeType !== 'string' || typeof data.bytes !== 'number' || typeof data.width !== 'number' || typeof data.height !== 'number') {
    throw new AgentToolError('FILE_ERROR', 'image processing returned an unexpected result')
  }
  if (access.usedBytes + data.bytes > MAX_IMAGE_TOTAL_BYTES) {
    throw new AgentToolError('REJECTED', `image size budget reached (${Math.round(MAX_IMAGE_TOTAL_BYTES / (1024 * 1024))}MB per run); ask the user to attach the remaining images to a message instead`)
  }
  const imagePath = await access.save({ id: `img-${contentHash.slice(0, 16)}`, mimeType: data.mimeType, dataUrl: data.dataUrl })
  access.injectedHashes.add(contentHash)
  access.usedCount += 1
  access.usedBytes += data.bytes

  const mimeType = data.mimeType || mimeTypeForImageFormat(header.format)
  return {
    ok: true,
    summary: `Read image ${label} (${data.width}×${data.height})`,
    detail: `${label}\n${data.width}×${data.height} · ${Math.max(1, Math.round(data.bytes / 1024))}KB · images ${access.usedCount}/${maxImagesPerRun}`,
    data: { ok: true, path: label, width: data.width, height: data.height, mimeType },
    image: { path: imagePath, label, mimeType, width: data.width, height: data.height, sha256: contentHash },
  }
}
