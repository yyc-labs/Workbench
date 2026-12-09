import { ArchiveRestore } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'

/** 项目已被移除时只剩路径：用最后一段目录名兜底，比显示裸 id 好读。 */
function projectFallbackName(projectPath: string): string {
  const trimmed = projectPath.replace(/[\\/]+$/, '')
  const segment = trimmed.split(/[\\/]/).pop()
  return segment ?? ''
}

/**
 * 设置 → 功能 → 本地 Agent 里的「已归档对话」。
 *
 * 归档只影响侧栏可见性：会话正文仍在磁盘上，所以这里能列出并一键恢复到「最近对话」。
 * 列表数据来自主进程的归档索引（含标题与项目路径快照），不需要为了看一眼归档项把全部 run 读回来。
 */
export function LocalAgentArchivedThreads() {
  const { t, formatDateTime } = useI18n()
  const archivedThreads = useAppStore((s) => s.localAgentArchivedThreads)
  const archivedLoaded = useAppStore((s) => s.localAgentArchivedLoaded)
  const loadArchivedThreads = useAppStore((s) => s.loadLocalAgentArchivedThreads)
  const setThreadArchived = useAppStore((s) => s.setLocalAgentThreadArchived)
  const projects = useAppStore((s) => s.projects)
  const [restoringKey, setRestoringKey] = useState<string | null>(null)

  useEffect(() => {
    if (archivedLoaded) return
    void loadArchivedThreads().catch(() => undefined)
  }, [archivedLoaded, loadArchivedThreads])

  const projectNameById = useMemo(() => new Map(projects.map((project) => [project.id, projectDisplayName(project)])), [projects])

  const handleRestore = async (projectId: string, threadId: string) => {
    const key = `${projectId}\u0000${threadId}`
    setRestoringKey(key)
    const result = await setThreadArchived(projectId, threadId, false)
    setRestoringKey(null)
    if (!result.ok) {
      toast.error(t('localAgent.archive.restoreFailed'))
      return
    }
    toast.success(t('localAgent.archive.restored'))
  }

  return (
    <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.archive.settingsTitle')}</h3>
        <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{archivedThreads.length}</span>
      </div>
      <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.archive.settingsNote')}</p>

      {archivedThreads.length === 0 ? (
        <p className="mt-3 rounded-[16px] border border-dashed border-[color:var(--color-border)] px-4 py-4 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.archive.settingsEmpty')}</p>
      ) : (
        <div className="mt-3 max-h-[320px] space-y-1.5 overflow-y-auto overscroll-contain pr-1.5">
          {/* 归档可能很多：列表限高内滚，面板其余内容不被拉长（与设置页其它列表同一口径）。 */}
          {archivedThreads.map((thread) => {
            const key = `${thread.projectId}\u0000${thread.threadId}`
            const projectName = projectNameById.get(thread.projectId) ?? projectFallbackName(thread.projectPath) ?? ''
            return (
              <div key={key} className="flex flex-wrap items-center gap-2 rounded-[16px] border px-4 py-2.5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-[color:var(--color-foreground)]">{thread.title || t('localAgent.runTitleFallback')}</div>
                  <div className="mt-0.5 truncate text-[10px] text-[color:var(--color-muted-foreground)]">
                    {projectName || t('localAgent.archive.unknownProject')} · {t('localAgent.archive.archivedAt', { time: formatDateTime(thread.archivedAt) })}
                  </div>
                </div>
                <button
                  type="button"
                  className="quiet-control inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)] disabled:opacity-50"
                  disabled={restoringKey === key}
                  onClick={() => {
                    void handleRestore(thread.projectId, thread.threadId)
                  }}
                >
                  <ArchiveRestore className="h-3 w-3" strokeWidth={1.8} />
                  {t('localAgent.archive.restore')}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
