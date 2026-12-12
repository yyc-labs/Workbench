import { Capacitor, type Plugin, type PluginListenerHandle, registerPlugin } from '@capacitor/core'

/**
 * Android「打开方式」桥。
 *
 * 原生侧把外部文件复制到应用缓存后才返回路径，所以这里拿到的永远是应用内文件；
 * JS 只用 `convertFileSrc` 读这些缓存副本，不接触原始 content:// 授权。
 */
export type OpenedFileDescriptor = {
  id: string
  name: string
  mimeType: string
  size: number
  /** 应用缓存里的绝对路径；复制失败时为空串。 */
  path: string
  openedAt: number
  /** `size-limit` / `copy-failed` 等：有值时列表只展示、不预览。 */
  error?: string
}

export type PendingOpenFiles = {
  files: OpenedFileDescriptor[]
  /** 仍有文件在后台复制：调用方稍后重试。 */
  busy: boolean
}

interface WorkbenchFileOpenPluginApi extends Plugin {
  getPending(): Promise<PendingOpenFiles>
  stagePickedFile(options: { name: string; mimeType: string; base64: string }): Promise<OpenedFileDescriptor>
  deleteStagedFile(options: { path: string }): Promise<void>
}

const WorkbenchFileOpen = registerPlugin<WorkbenchFileOpenPluginApi>('WorkbenchFileOpen')

/** 目前只有 Android 原生插件；iOS/Web 走空实现，不阻断页面。 */
export function isOpenWithSupported(): boolean {
  return Capacitor.getPlatform() === 'android'
}

export async function collectPendingOpenFiles(): Promise<PendingOpenFiles> {
  if (!isOpenWithSupported()) return { files: [], busy: false }
  try {
    const result = await WorkbenchFileOpen.getPending()
    return { files: Array.isArray(result.files) ? result.files : [], busy: Boolean(result.busy) }
  } catch {
    return { files: [], busy: false }
  }
}

export async function stagePickedFile(file: File): Promise<OpenedFileDescriptor> {
  if (!isOpenWithSupported()) throw new Error('open-with-unavailable')
  const base64 = await fileToBase64(file)
  return WorkbenchFileOpen.stagePickedFile({
    name: file.name || 'file',
    mimeType: file.type || 'application/octet-stream',
    base64,
  })
}

export async function deleteStagedFile(path: string): Promise<void> {
  if (!isOpenWithSupported() || !path) return
  await WorkbenchFileOpen.deleteStagedFile({ path }).catch(() => undefined)
}

export async function addFileOpenListener(callback: (file: OpenedFileDescriptor) => void): Promise<PluginListenerHandle | null> {
  if (!isOpenWithSupported()) return null
  return WorkbenchFileOpen.addListener('fileOpen', (payload: { files?: OpenedFileDescriptor[] }) => {
    for (const file of payload.files ?? []) callback(file)
  })
}

/** 文件管理器/分享面板通常限制单帧大小，这里分块拼 base64，避免超长参数直接把桥打挂。 */
async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}
