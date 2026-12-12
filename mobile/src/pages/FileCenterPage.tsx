import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { FilePreviewPanel, FilePreviewProvider } from 'workbench-file-preview'
import { CloseIcon, FileIcon, FolderIcon, PlusIcon } from '../components/icons'
import { MarkdownTocLayer } from '../components/MarkdownTocLayer'
import { RecentFilesSection } from '../components/RecentFilesSection'
import { pushBackOverlay } from '../lib/backOverlays'
import { externalPreviewFile, useExternalFilePreviewServices } from '../lib/externalFilePreviewHost'
import { formatBytes, formatRelative } from '../lib/format'
import { usePreviewFontSize } from '../lib/previewFontSize'
import { useMarkdownToc } from '../lib/useMarkdownToc'
import { type OpenedFileDescriptor, deleteStagedFile, isOpenWithSupported, stagePickedFile } from '../native/fileOpen'
import { type ExternalFileEntry, type ExternalFileSource, loadExternalFiles, recordExternalFile, removeExternalFile } from '../services/external-files'

/** 选择器只做提示，不限制最终可读类型：部分系统选择器允许「显示全部文件」。 */
const PICK_ACCEPT =
  '.md,.markdown,.mdx,.json,.jsonc,.js,.mjs,.cjs,.jsx,.ts,.mts,.cts,.tsx,.py,.go,.rs,.java,.kt,.c,.h,.cc,.cpp,.hpp,.cs,.rb,.php,.swift,.sql,.sh,.bash,.zsh,.yaml,.yml,.toml,.ini,.conf,.cfg,.xml,.css,.scss,.less,.vue,.svelte,.graphql,.gql,.proto,.txt,.log,text/*,application/json,application/javascript,application/xml,application/x-yaml,application/toml'

const EMPTY_ENTRY: ExternalFileEntry = { id: '', name: '', mimeType: 'application/octet-stream', size: 0, path: '', openedAt: 0, source: 'picked' }

/** 选择器文件要经桥传 base64，比系统「打开方式」直落缓存更吃内存，单独压一档。 */
const MAX_PICK_BYTES = 8 * 1024 * 1024

function descriptorToEntry(file: OpenedFileDescriptor, source: ExternalFileSource): ExternalFileEntry {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    size: file.size,
    path: file.path,
    openedAt: file.openedAt,
    source,
    ...(file.error ? { error: file.error } : {}),
  }
}

/**
 * 独立文件中心：系统「打开方式」、本机选择文件、最近预览的项目文件都在这一页。
 *
 * 外部文件正文只存在应用缓存里，所以这里只持有元数据；预览时再按路径读字节。
 */
export function FileCenterPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [files, setFiles] = useState<ExternalFileEntry[]>(() => loadExternalFiles())
  const [active, setActive] = useState<{ entry: ExternalFileEntry; file?: File | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [previewFontSize, setPreviewFontSize] = usePreviewFontSize()
  const requestedOpenId = useMemo(() => new URLSearchParams(location.search).get('open'), [location.search])

  const closePreview = useCallback(() => {
    setActive(null)
    if (requestedOpenId) navigate('/files', { replace: true })
  }, [navigate, requestedOpenId])

  useEffect(() => {
    if (!active) return
    return pushBackOverlay(closePreview)
  }, [active, closePreview])

  // 系统「打开方式」由 OpenWithBridge 先落记录再带 ?open= 跳过来；这里按 id 找记录。
  useEffect(() => {
    if (!requestedOpenId) return
    const stored = loadExternalFiles()
    setFiles(stored)
    const entry = stored.find((item) => item.id === requestedOpenId)
    if (!entry) {
      setNotice('这条外部文件记录已失效，请从其他应用重新打开。')
      return
    }
    if (entry.error) {
      setNotice(entry.error === 'size-limit' ? '文件超过 32MB，暂不支持预览。' : '文件读取失败，请从其他应用重新打开。')
      return
    }
    setNotice(null)
    setActive({ entry })
  }, [requestedOpenId])

  const openEntry = useCallback((entry: ExternalFileEntry) => {
    if (entry.error) {
      setNotice(entry.error === 'size-limit' ? '文件超过 32MB，暂不支持预览。' : '文件读取失败，请从其他应用重新打开。')
      return
    }
    setNotice(null)
    setActive({ entry })
  }, [])

  const handleRemove = useCallback(
    (entry: ExternalFileEntry) => {
      setFiles(removeExternalFile(entry.id))
      if (active?.entry.id === entry.id) {
        setActive(null)
        if (requestedOpenId) navigate('/files', { replace: true })
      }
      void deleteStagedFile(entry.path)
    },
    [active?.entry.id, navigate, requestedOpenId],
  )

  const handlePick = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > MAX_PICK_BYTES) {
      setNotice('文件超过 8MB，暂不支持导入。')
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      if (!isOpenWithSupported()) {
        // 浏览器调试没有原生缓存：只在本次会话里直接用 File 预览。
        setActive({
          entry: { id: `web-${Date.now()}`, name: file.name || 'file', mimeType: file.type || 'application/octet-stream', size: file.size, path: '', openedAt: Date.now(), source: 'picked' },
          file,
        })
        return
      }
      const descriptor = await stagePickedFile(file)
      const entry = descriptorToEntry(descriptor, 'picked')
      setFiles(recordExternalFile(entry))
      if (descriptor.error) {
        setNotice(descriptor.error === 'size-limit' ? '文件超过 32MB，暂不支持预览。' : '文件读取失败，请重试。')
        return
      }
      setActive({ entry })
    } catch (error) {
      setNotice(error instanceof Error && error.message === 'size-limit' ? '文件超过 32MB，暂不支持预览。' : '打开文件失败，请重试。')
    } finally {
      setBusy(false)
    }
  }, [])

  const previewFile = useMemo(() => (active ? externalPreviewFile(active.entry) : null), [active])
  const previewServices = useExternalFilePreviewServices({ entry: active?.entry ?? EMPTY_ENTRY, file: active?.file })
  const toc = useMarkdownToc()

  return (
    <div className="screen">
      <div className="screen-body with-tabs">
        <div className="stack" style={{ paddingTop: 8 }}>
          <div>
            <h2 className="screen-title">文件</h2>
            <p className="screen-sub">从其他应用打开，或选择手机上的文件；与电脑项目文件分开。</p>
          </div>

          <div className="file-center-actions">
            <button type="button" className="file-center-action" disabled={busy} onClick={() => inputRef.current?.click()}>
              <span className="file-center-action-icon">
                <PlusIcon size={18} />
              </span>
              <span className="file-center-action-text">
                <b>{busy ? '正在导入…' : '选择本机文件'}</b>
                <small>Markdown、代码、JSON、文本</small>
              </span>
            </button>
            <button type="button" className="file-center-action" onClick={() => navigate('/projects')}>
              <span className="file-center-action-icon">
                <FolderIcon size={18} />
              </span>
              <span className="file-center-action-text">
                <b>浏览项目文件</b>
                <small>进入项目查看文件树</small>
              </span>
            </button>
          </div>

          {notice ? <div className="card tiny-note">{notice}</div> : null}

          <div className="section-label">
            <span className="sec-dot" />
            外部文件
            <span className="sheet-group-count">{files.length}</span>
          </div>
          {files.length === 0 ? (
            <div className="empty">还没有从其他应用打开过文件。用系统「打开方式」选择 Workbench，或先选一个本机文件。</div>
          ) : (
            <div className="card list">
              {files.map((entry) => (
                <div key={entry.id} className="recent-file-row">
                  <button type="button" className="recent-file-open" onClick={() => openEntry(entry)}>
                    <span className="recent-file-icon">
                      <FileIcon size={16} />
                    </span>
                    <span className="recent-file-main">
                      <span className="recent-file-name">{entry.name}</span>
                      <span className="recent-file-sub">
                        <span>{entry.error ? '无法预览' : `${entry.source === 'open-with' ? '系统打开' : '本机选择'} · ${formatBytes(entry.size)} · ${formatRelative(entry.openedAt)}`}</span>
                      </span>
                    </span>
                  </button>
                  <button type="button" className="recent-file-remove" aria-label="删除这条记录" onClick={() => handleRemove(entry)}>
                    <CloseIcon size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <RecentFilesSection label="最近预览的项目文件" limit={8} />

          <p className="tiny-note">系统「打开方式」只关联 Markdown 与代码类文件；HTML、PDF、Office 文档仍交给专门的应用。</p>

          <input ref={inputRef} type="file" hidden accept={PICK_ACCEPT} onChange={(event) => void handlePick(event)} />
        </div>
      </div>

      {previewFile && active ? (
        <div className="file-preview-sheet file-preview-sheet--panel">
          <FilePreviewProvider services={previewServices}>
            <FilePreviewPanel key={`${active.entry.id}:${active.entry.openedAt}`} file={previewFile} fontSize={previewFontSize} onFontSizeChange={setPreviewFontSize} onClose={closePreview} headerActions={toc.headerAction} onMarkdownContextChange={toc.setContext} />
          </FilePreviewProvider>
          <MarkdownTocLayer toc={toc} />
        </div>
      ) : null}
    </div>
  )
}
