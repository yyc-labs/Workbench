import { App as CapacitorApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { type OpenedFileDescriptor, addFileOpenListener, collectPendingOpenFiles, isOpenWithSupported } from '../native/fileOpen'
import { recordExternalFile } from '../services/external-files'

const RETRY_MS = 400
const MAX_RETRIES = 30

/**
 * 把系统「打开方式」投递的文件落进文件中心，并跳到对应预览。
 *
 * 原生侧复制大文件是后台线程，首次 `getPending` 可能拿不到已完成项（busy=true），
 * 这里短间隔重试直到清空；事件与轮询的条目按 id 去重。
 */
export function OpenWithBridge() {
  const navigate = useNavigate()
  const handledRef = useRef<Set<string>>(new Set())
  const retryRef = useRef<number | null>(null)
  const retriesRef = useRef(0)

  useEffect(() => {
    if (!isOpenWithSupported()) return
    let disposed = false
    let listener: PluginListenerHandle | null = null

    const open = (files: OpenedFileDescriptor[]) => {
      let first: OpenedFileDescriptor | null = null
      let firstAny: OpenedFileDescriptor | null = null
      for (const file of files) {
        if (handledRef.current.has(file.id)) continue
        handledRef.current.add(file.id)
        recordExternalFile({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          path: file.path,
          openedAt: file.openedAt,
          source: 'open-with',
          ...(file.error ? { error: file.error } : {}),
        })
        if (!firstAny) firstAny = file
        if (!first && !file.error) first = file
      }
      // 全部失败时也带 id 跳过去：文件中心会给出「无法预览」的原因，而不是静默吞掉。
      const target = first ?? firstAny
      if (target) navigate(`/files?open=${encodeURIComponent(target.id)}`)
    }

    const drain = async () => {
      if (disposed) return
      const result = await collectPendingOpenFiles()
      if (disposed) return
      open(result.files)
      if (result.busy && retriesRef.current < MAX_RETRIES) {
        retriesRef.current += 1
        if (retryRef.current !== null) window.clearTimeout(retryRef.current)
        retryRef.current = window.setTimeout(() => {
          retryRef.current = null
          void drain()
        }, RETRY_MS)
      }
    }

    void drain()
    void addFileOpenListener((file) => open([file])).then((added) => {
      if (disposed) void added?.remove()
      else listener = added
    })
    const resume = CapacitorApp.addListener('resume', () => {
      retriesRef.current = 0
      void drain()
    })

    return () => {
      disposed = true
      if (retryRef.current !== null) window.clearTimeout(retryRef.current)
      if (listener) void listener.remove()
      void resume.then((sub) => sub.remove()).catch(() => undefined)
    }
  }, [navigate])

  return null
}
