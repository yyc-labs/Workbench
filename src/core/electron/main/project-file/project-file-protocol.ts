import { protocol, session } from 'electron'
import { projectIdFromPath } from '../../../shared/rules'
import { APP_BROWSER_WEBVIEW_PARTITION } from '../../../shared/types'
import { loadConfig } from '../config'
import { injectHtmlPreviewBootstrap, isHtmlPreviewContentType } from './project-file-preview-inject'
import { mimeTypeFromPreviewPath, openValidatedFileHandle } from './shared'

const WORKBENCH_SCHEME = 'yyc-workbench'

export function registerYycWorkbenchScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: WORKBENCH_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        bypassCSP: false,
        stream: false,
      },
    },
  ])
}

/** 协议请求处理：项目内文件先校验路径，再按 HTML / 其它 MIME 分流返回。 */
async function handleWorkbenchRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    const projectId = url.hostname
    const relativePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    const previewTheme = url.searchParams.get('theme') === 'dark' ? 'dark' : 'light'
    const project = loadConfig().projects.find((item) => projectIdFromPath(item.path) === projectId)
    if (!project) {
      return new Response('Not Found', { status: 404 })
    }

    const opened = await openValidatedFileHandle(project.path, relativePath)
    const { fileHandle } = opened
    try {
      const buffer = await fileHandle.readFile()
      const contentType = mimeTypeFromPreviewPath(relativePath)
      if (isHtmlPreviewContentType(contentType)) {
        // Inject fallback CSS variables / icon font into standalone preview docs.
        // Wrap the Buffer in a Uint8Array so the bytes satisfy Response's BodyInit
        // type under the genericized @types/node Buffer; runtime behavior is identical.
        return new Response(new Uint8Array(injectHtmlPreviewBootstrap(buffer, previewTheme)), {
          headers: { 'content-type': `${contentType}; charset=utf-8`, 'cache-control': 'no-cache' },
        })
      }
      return new Response(buffer, {
        headers: { 'content-type': contentType, 'cache-control': 'no-cache' },
      })
    } finally {
      await fileHandle.close().catch(() => undefined)
    }
  } catch {
    return new Response('Not Found', { status: 404 })
  }
}

export function registerYycWorkbenchHandler(): void {
  protocol.handle(WORKBENCH_SCHEME, handleWorkbenchRequest)
  // 内置浏览器面板跑在独立持久 partition 里，有自己的 session：协议必须在那边
  // 也注册，否则面板里打开项目 HTML 预览会报 ERR_UNKNOWN_URL_SCHEME。
  try {
    void session.fromPartition(APP_BROWSER_WEBVIEW_PARTITION).protocol.handle(WORKBENCH_SCHEME, handleWorkbenchRequest)
  } catch {
    // partition session 不可用（极端环境）：面板仍可浏览外网站点。
  }
}
