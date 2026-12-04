import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { LruCache } from '../../../shared/lruCache'
import type { FilePreviewKind, FilePreviewStreamResult } from '../../../shared/types'

/**
 * 媒体预览的流式协议。
 *
 * 图片 / 音视频以前是「主进程整读 → base64 → IPC → renderer 解码 → blob」，
 * 一份 10MB 视频在内存里会同时存在 4 份（原始 buffer、1.33 倍 base64 字符串、
 * 字符串的克隆、解码后的字节），video 还没有 Range 就无法拖动进度。
 *
 * 这里改成：renderer 先向主进程申请一个**授权令牌**，拿到 `yyc-file://stream/<token>`，
 * 之后 `<img>/<video>/<audio>` 直接按 URL 取字节，主进程按需流式读取并支持 Range。
 * 协议只认令牌，不接受任意路径——renderer 无法用它读白名单外的文件。
 */
const FILE_STREAM_SCHEME = 'yyc-file'
/** 同时有效的授权令牌上限：每个条目只是路径+MIME+大小，留足余量避免长视频播放中被后来者淘汰。 */
const MAX_AUTHORIZED_STREAMS = 64

type AuthorizedStream = {
  filePath: string
  mimeType: string
  size: number
}

const authorizedStreams = new LruCache<string, AuthorizedStream>(MAX_AUTHORIZED_STREAMS)

export function registerFileStreamScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: FILE_STREAM_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        // img/video/audio 是 no-cors 请求，但仍要让渲染进程能按流式响应读到字节。
        corsEnabled: true,
        bypassCSP: false,
        stream: true,
      },
    },
  ])
}

/** 解析 `bytes=start-end`：只支持单区间（足够 video seek），非法/越界返回 null。 */
function parseRangeHeader(value: string, total: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return null

  if (!rawStart) {
    // `bytes=-N`：末尾 N 字节。
    const suffixLength = Number(rawEnd)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null
    return { start: Math.max(0, total - suffixLength), end: total - 1 }
  }

  const start = Number(rawStart)
  const end = rawEnd ? Number(rawEnd) : total - 1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null
  return { start, end: Math.min(end, total - 1) }
}

function streamResponse(filePath: string, mimeType: string, start: number | undefined, end: number | undefined, total: number): Response {
  const nodeStream = createReadStream(filePath, start === undefined || end === undefined ? undefined : { start, end })
  const headers: Record<string, string> = {
    'content-type': mimeType || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
    'access-control-allow-origin': '*',
  }
  if (start !== undefined && end !== undefined) {
    headers['content-length'] = String(end - start + 1)
    headers['content-range'] = `bytes ${start}-${end}/${total}`
  } else {
    headers['content-length'] = String(total)
  }
  // Node 的 ReadableStream 与 DOM 的 BodyInit 类型不同源，运行时等价。
  const body = Readable.toWeb(nodeStream) as unknown as ReadableStream
  return new Response(body, { status: start === undefined ? 200 : 206, headers })
}

export function registerFileStreamHandler(): void {
  protocol.handle(FILE_STREAM_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const token = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || url.hostname
      const authorized = authorizedStreams.get(token)
      if (!authorized) return new Response('Not Found', { status: 404 })

      const stats = await stat(authorized.filePath)
      if (!stats.isFile()) return new Response('Not Found', { status: 404 })
      const total = stats.size

      const rangeHeader = request.headers.get('range')
      if (rangeHeader) {
        const range = parseRangeHeader(rangeHeader, total)
        if (!range) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' } })
        return streamResponse(authorized.filePath, authorized.mimeType, range.start, range.end, total)
      }

      return streamResponse(authorized.filePath, authorized.mimeType, undefined, undefined, total)
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })
}

/**
 * 给已通过业务校验的磁盘路径签发流式 URL。
 * 调用方必须先完成路径归属与大小限制校验（项目根校验 / 预览白名单），这里只负责发令牌。
 */
export async function authorizeFileStreamPath(filePath: string, kind: FilePreviewKind, mimeType: string): Promise<FilePreviewStreamResult> {
  const stats = await stat(filePath)
  if (!stats.isFile()) throw new Error('File preview path is not a regular file.')
  const token = randomUUID()
  authorizedStreams.set(token, { filePath, mimeType, size: stats.size })
  return {
    url: `${FILE_STREAM_SCHEME}://stream/${token}`,
    path: filePath,
    kind,
    mimeType,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
  }
}
