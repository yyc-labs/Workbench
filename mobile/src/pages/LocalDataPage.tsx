import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeftIcon, DatabaseIcon, FolderIcon, TrashIcon } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { formatBytes, formatRelative } from '../lib/format'
import type { FileCacheStats } from '../services/local-store/types'
import { getLocalStoreInstance, useAppStore } from '../state/appStore'

export function LocalDataPage() {
  const navigate = useNavigate()
  const stats = useAppStore((state) => state.stats)
  const threads = useAppStore((state) => state.threads)
  const cacheBusy = useAppStore((state) => state.cacheBusy)
  const actions = useAppStore((state) => state.actions)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fileStats, setFileStats] = useState<FileCacheStats | null>(null)
  const [fileBusy, setFileBusy] = useState(false)

  const loadFileStats = async () => {
    try {
      setFileStats(await getLocalStoreInstance().fileCacheStats())
    } catch {
      setFileStats(null)
    }
  }

  useEffect(() => {
    void actions.refreshStats()
    void loadFileStats()
  }, [actions])

  const logicalBytes = stats.pageCount * stats.pageSize

  return (
    <div className="screen">
      <div className="screen-body">
        <div className="row" style={{ paddingTop: 8 }}>
          <button type="button" className="icon-btn" aria-label="返回" onClick={() => navigate(-1)}>
            <ArrowLeftIcon size={18} />
          </button>
          <h2 style={{ fontSize: 20, fontWeight: 700 }}>本地数据</h2>
        </div>
        <p className="screen-sub">只用于离线查看与重连加速。桌面日志永远是权威来源，本地缓存随时可清。</p>

        <div className="card pad-card" style={{ marginTop: 14 }}>
          <div className="row row-lg" style={{ gap: 10 }}>
            <span className="sec-ic">
              <DatabaseIcon size={17} />
            </span>
            <div>
              <div className="card-title">存储占用</div>
              <div className="card-sub">逻辑分配量包含已回收但未归还的空闲页，两者不要相加。</div>
            </div>
          </div>
          <div className="stat-row" style={{ gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
            <div>
              <b>{formatBytes(logicalBytes)}</b>
              <span>数据库逻辑占用</span>
            </div>
            <div>
              <b>{formatBytes(stats.reclaimableBytes)}</b>
              <span>可回收空间</span>
            </div>
            <div>
              <b>{formatBytes(stats.dbBytes)}</b>
              <span>主库文件</span>
            </div>
            <div>
              <b>{formatBytes(stats.walBytes)}</b>
              <span>-wal</span>
            </div>
            <div>
              <b>{formatBytes(stats.shmBytes)}</b>
              <span>-shm</span>
            </div>
            <div>
              <b>{threads.length}</b>
              <span>缓存会话</span>
            </div>
          </div>
          <button type="button" className="btn btn-quiet" style={{ marginTop: 12 }} disabled={cacheBusy} onClick={() => void actions.compactCache()}>
            {cacheBusy ? '正在压缩…' : '压缩存储'}
          </button>
        </div>

        <div className="section-label" style={{ marginTop: 16 }}>
          <span className="sec-dot" />
          文件缓存
        </div>
        <div className="card pad-card" style={{ marginTop: 8 }}>
          <div className="row row-lg" style={{ gap: 10 }}>
            <span className="sec-ic">
              <FolderIcon size={17} />
            </span>
            <div>
              <div className="card-title">浏览过的目录与文件</div>
              <div className="card-sub">只用于离线查看；电脑上的文件不会因为清理而变动。</div>
            </div>
          </div>
          <div className="stat-row" style={{ gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            <div>
              <b>{fileStats?.dirs ?? 0}</b>
              <span>目录</span>
            </div>
            <div>
              <b>{fileStats?.files ?? 0}</b>
              <span>文件正文</span>
            </div>
            <div>
              <b>{formatBytes(fileStats?.bytes ?? 0)}</b>
              <span>占用</span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-quiet"
            style={{ marginTop: 12 }}
            disabled={fileBusy || (fileStats?.projects ?? 0) === 0}
            onClick={() => {
              setFileBusy(true)
              void getLocalStoreInstance()
                .clearFileCache()
                .then(loadFileStats)
                .finally(() => setFileBusy(false))
            }}
          >
            {fileBusy ? '正在清理…' : '清空文件缓存'}
          </button>
        </div>
        <p className="tiny-note">只清手机上的文件列表与预览内容，电脑上的文件不受影响；下次打开会重新拉取。</p>

        <div className="section-label" style={{ marginTop: 16 }}>
          <span className="sec-dot" />
          按会话清理
        </div>
        <div className="card list" style={{ marginTop: 8 }}>
          {threads.length === 0 ? <div className="empty">还没有缓存任何会话。</div> : null}
          {threads.map((thread) => (
            <div key={`${thread.projectId}-${thread.id}`} className="thread" style={{ cursor: 'default' }}>
              <div className="thread-main">
                <div className="thread-title">{thread.title || '未命名会话'}</div>
                <div className="thread-sub">{formatRelative(thread.updatedAt)}</div>
              </div>
              <button type="button" className="icon-btn" aria-label="清理缓存" onClick={() => void actions.clearThreadCache(thread.projectId, thread.id)}>
                <TrashIcon size={14} />
              </button>
            </div>
          ))}
        </div>
        <p className="tiny-note">清理会同时失效同步游标；下次进入会话会从电脑重新拉取完整历史。</p>

        <button type="button" className="danger-row" style={{ marginTop: 16 }} onClick={() => setConfirmOpen(true)}>
          清空全部本地数据
        </button>
        <p className="tiny-note" style={{ textAlign: 'center' }}>
          不影响电脑上的任何会话。
        </p>
      </div>

      <Sheet open={confirmOpen} title="清空全部本地数据？" onClose={() => setConfirmOpen(false)}>
        <p className="screen-sub" style={{ marginBottom: 14 }}>
          本机会话、消息与同步游标会被全部删除，不影响电脑上的会话。清空后需要重新从电脑拉取快照。
        </p>
        <button
          type="button"
          className="btn btn-primary btn-block"
          style={{ background: 'var(--danger)' }}
          onClick={() => {
            setConfirmOpen(false)
            void actions.clearAllCache()
          }}
        >
          清空
        </button>
      </Sheet>
    </div>
  )
}
