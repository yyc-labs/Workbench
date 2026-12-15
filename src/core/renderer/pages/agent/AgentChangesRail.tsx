import { ArrowLeft, FilePenLine, FilePlus2, FileSearch, Folder, FolderTree, Trash2 } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionRef } from '../../../shared/agentRuntime/types'
import type { LocalAgentChangeDiffResult, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { parentDirectory } from '../code/code.helpers'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { FileViewerOpenButton } from '../code/viewers/fileViewerShared'
import { DetailGitDiffEditor } from '../detail/DetailGitDiffEditor'
import { ToolbarPopover } from '../sessions/ToolbarPopover'
import { AgentFileCard } from './AgentFileCard'
import { isLocalAgentRunActive } from './agent.ui'
import type { AggregatedSessionChange } from './agentRail.changes'

type AgentChangesListProps = {
  /** 已在「产出」展示的文件不重复出现，由概览传入去重后的改动。 */
  changes: AggregatedSessionChange[]
  /** 当前会话的全部轮次；仅用于判断是否正在运行。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
  onSelect: (change: AggregatedSessionChange) => void
  onOpenOriginal: (change: AggregatedSessionChange) => void
}

/** 概览「审阅」分区内容：本会话 Agent 编辑过的文件卡片列表（限高与折叠由分区容器负责）。 */
export function AgentChangesList({ changes, turns, selectedThreadId, onSelect, onOpenOriginal }: AgentChangesListProps) {
  const { t } = useI18n()
  const latestTurn = turns[turns.length - 1] ?? null
  const running = latestTurn ? isLocalAgentRunActive(latestTurn.summary.status) : false

  return (
    <div className="space-y-1.5 px-2 pb-3 pt-1">
      {!selectedThreadId ? (
        <SectionEmpty icon={<FilePenLine className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />} title={t('localAgent.rail.reviewNoThread')} hint={t('localAgent.rail.reviewNoThreadHint')} />
      ) : changes.length === 0 ? (
        <SectionEmpty icon={<FilePenLine className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />} title={t('localAgent.rail.reviewEmpty')} hint={running ? t('localAgent.rail.reviewRunning') : t('localAgent.rail.reviewEmptyHint')} />
      ) : (
        changes.map((change) => {
          const Icon = change.kind === 'create' ? FilePlus2 : change.kind === 'delete' ? Trash2 : FilePenLine
          return (
            <div key={change.path} className="flex w-full min-w-0 items-center gap-1">
              <div className="min-w-0 flex-1">
                <AgentFileCard
                  path={change.path}
                  draggable={change.scope !== 'absolute'}
                  tone="review"
                  icon={<Icon className="h-4 w-4 shrink-0 text-[color:var(--color-warning)]" strokeWidth={1.7} />}
                  onClick={() => onSelect(change)}
                  trailing={
                    <>
                      {change.scope === 'absolute' ? <span className="rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.externalTag')}</span> : null}
                      {change.subagent ? (
                        <span className="rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]" title={change.subagent.goal}>
                          {t('localAgent.subagent.changeTag')}
                        </span>
                      ) : null}
                      {change.undone ? <span className="rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.undone')}</span> : null}
                      <span className="text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>
                      <span className="text-[10px] tabular-nums text-[color:var(--color-destructive)]">-{change.removed}</span>
                    </>
                  }
                />
              </div>
              <Tooltip content={t('localAgent.rail.openOriginalFile')} delayMs={80}>
                <button
                  type="button"
                  aria-label={t('localAgent.rail.openOriginalFile')}
                  onClick={() => onOpenOriginal(change)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                >
                  <FileSearch className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            </div>
          )
        })
      )}
    </div>
  )
}

type AgentReviewDetailProps = {
  projectId: string
  projectPath: string
  /** 已在「产出」展示的文件不重复出现在目录卡片里，由概览传入去重后的改动。 */
  changes: AggregatedSessionChange[]
  selected: AggregatedSessionChange
  /** ACP 等外部会话引用：非空时 diff 走 Host 写入备份，不查本机 run。 */
  externalSessionRef?: AgentSessionRef | null
  onSelect: (change: AggregatedSessionChange) => void
  onOpenOriginal: (change: AggregatedSessionChange) => void
  onBack: () => void
}

type DiffState = 'loading' | 'ready' | 'error'

/** 审阅详情（整栏钻取）：首次写入前 vs 当前磁盘的 diff。 */
export function AgentReviewDetail({ projectId, projectPath, changes, selected, externalSessionRef = null, onSelect, onOpenOriginal, onBack }: AgentReviewDetailProps) {
  const [diff, setDiff] = useState<LocalAgentChangeDiffResult | null>(null)
  const [diffState, setDiffState] = useState<DiffState>('loading')

  useEffect(() => {
    let cancelled = false
    setDiffState('loading')
    const startedAt = Date.now()
    console.log(`[agent-rail-changes] diff start ${selected.path} first=${selected.firstRunId}#${selected.firstSeq} last=${selected.lastRunId}#${selected.lastSeq}`)
    const request = externalSessionRef ? window.electronAPI.getAgentRuntimeExternalChangeDiff(externalSessionRef, selected.path, selected.kind) : window.electronAPI.getAgentRuntimeNativeChangeDiff(projectId, selected.firstRunId, selected.firstSeq, selected.lastRunId, selected.lastSeq)
    void request
      .then((result) => {
        if (cancelled) return
        console.log(`[agent-rail-changes] diff end ${selected.path} +${Date.now() - startedAt}ms ok=${result.ok}`)
        setDiff(result)
        setDiffState(result.ok ? 'ready' : 'error')
      })
      .catch((error) => {
        if (cancelled) return
        console.warn(`[agent-rail-changes] diff failed ${selected.path} +${Date.now() - startedAt}ms`, error)
        setDiffState('error')
      })
    return () => {
      cancelled = true
    }
  }, [projectId, selected, externalSessionRef?.agentId, externalSessionRef?.connectionId, externalSessionRef?.projectId, externalSessionRef?.sessionId])

  return <ChangeDiffView projectId={projectId} projectPath={projectPath} selected={selected} diff={diff} diffState={diffState} changes={changes} onSelect={onSelect} onOpenOriginal={onOpenOriginal} onBack={onBack} />
}

function SectionEmpty({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-3 py-4 text-center">
      {icon}
      <p className="text-[11px] text-[color:var(--color-foreground)]">{title}</p>
      <p className="text-[10px] leading-relaxed text-[color:var(--color-muted-foreground)]">{hint}</p>
    </div>
  )
}

function RailEmpty({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 px-5 text-center">
      {icon}
      <p className="text-xs text-[color:var(--color-foreground)]">{title}</p>
      <p className="text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{hint}</p>
    </div>
  )
}

type ChangeDiffViewProps = {
  projectId: string
  projectPath: string
  selected: AggregatedSessionChange
  diff: LocalAgentChangeDiffResult | null
  diffState: DiffState
  changes: AggregatedSessionChange[]
  onSelect: (change: AggregatedSessionChange) => void
  onOpenOriginal: (change: AggregatedSessionChange) => void
  onBack: () => void
}

function ChangeDiffView({ projectId, projectPath, selected, diff, diffState, changes, onSelect, onOpenOriginal, onBack }: ChangeDiffViewProps) {
  const { t } = useI18n()
  // 列表行是聚合快照；diff 返回后以主进程解析出的 path 为准。
  const filePath = diff?.ok ? diff.path : selected.path
  const banners: string[] = []
  if (diff?.ok) {
    if (diff.backupMissing) banners.push(t('localAgent.rail.backupMissing'))
    if (diff.drifted) banners.push(selected.undone ? t('localAgent.rail.driftedUndone') : t('localAgent.rail.drifted'))
    if (diff.modified === null) banners.push(t('localAgent.rail.modifiedUnavailable'))
  }
  const [foldersOpen, setFoldersOpen] = useState(false)
  const foldersAnchorRef = useRef<HTMLButtonElement | null>(null)
  // 审阅目录卡片：按目录聚合本会话改动文件（区别于工作区文件 tab 的完整项目树）。
  const folderGroups = useMemo(() => {
    const map = new Map<string, AggregatedSessionChange[]>()
    for (const change of changes) {
      const directory = parentDirectory(change.path) ?? ''
      const list = map.get(directory) ?? []
      list.push(change)
      map.set(directory, list)
    }
    return [...map.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([directory, items]) => ({
        directory,
        items: [...items].sort((left, right) => fileNameFromRelativePath(left.path).localeCompare(fileNameFromRelativePath(right.path))),
      }))
  }, [changes])

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 px-2.5 pb-1.5 pt-3">
        <Tooltip content={t('localAgent.rail.back')} delayMs={80}>
          <button type="button" aria-label={t('localAgent.rail.back')} onClick={onBack} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        <span
          draggable={selected.scope !== 'absolute'}
          onDragStart={
            selected.scope !== 'absolute'
              ? (event) => {
                  if (writeProjectPathsToDataTransfer(event.dataTransfer, [filePath]) === 0) event.preventDefault()
                }
              : undefined
          }
          onDragEnd={selected.scope !== 'absolute' ? endProjectPathDrag : undefined}
          className={`min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)] ${selected.scope !== 'absolute' ? 'cursor-grab active:cursor-grabbing' : ''}`}
          title={filePath}
        >
          {filePath}
        </span>
        <Tooltip content={t('localAgent.rail.reviewFilesTitle')} delayMs={80}>
          <button
            ref={foldersAnchorRef}
            type="button"
            aria-label={t('localAgent.rail.reviewFilesTitle')}
            aria-expanded={foldersOpen}
            onClick={() => setFoldersOpen((previous) => !previous)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          >
            <FolderTree className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        <Tooltip content={t('localAgent.rail.openOriginalFile')} delayMs={80}>
          <button
            type="button"
            aria-label={t('localAgent.rail.openOriginalFile')}
            onClick={() => onOpenOriginal(selected)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          >
            <FileSearch className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        {selected.scope === 'absolute' ? <FileViewerOpenButton filePath={filePath} iconOnly /> : projectPath ? <FileViewerOpenButton projectPath={projectPath} relativePath={filePath} iconOnly /> : null}
      </div>

      <ToolbarPopover open={foldersOpen} onClose={() => setFoldersOpen(false)} anchorRef={foldersAnchorRef} width={300} maxHeight={430} placement="left-top">
        <div className="flex shrink-0 items-center gap-1.5 px-3 pb-1 pt-2.5">
          <FolderTree className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.rail.reviewFilesTitle')}</span>
          <span className="ml-auto rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{changes.length}</span>
        </div>
        <div className="min-h-0 overflow-y-auto px-1.5 pb-1.5" style={{ height: 340 }}>
          {folderGroups.map((group) => (
            <section key={group.directory || '__root__'} className="pb-1">
              <div className="flex items-center gap-1 px-1.5 pb-0.5 pt-1.5 text-[10px] font-semibold text-[color:var(--color-muted-foreground)]">
                <Folder className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                <span className="min-w-0 truncate font-mono">{group.directory || t('localAgent.rail.projectRoot')}</span>
              </div>
              {group.items.map((change) => {
                const isActive = change.path === filePath
                return (
                  <button
                    key={change.path}
                    type="button"
                    draggable={change.scope !== 'absolute'}
                    onDragStart={
                      change.scope !== 'absolute'
                        ? (event) => {
                            if (writeProjectPathsToDataTransfer(event.dataTransfer, [change.path]) === 0) event.preventDefault()
                          }
                        : undefined
                    }
                    onDragEnd={change.scope !== 'absolute' ? endProjectPathDrag : undefined}
                    onClick={() => {
                      onSelect(change)
                      setFoldersOpen(false)
                    }}
                    className={`flex w-full items-center gap-1.5 rounded-[10px] px-1.5 py-1 text-left transition-colors ${isActive ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-foreground)]' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[11px]">{fileNameFromRelativePath(change.path)}</span>
                    <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>
                    <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-destructive)]">-{change.removed}</span>
                  </button>
                )
              })}
            </section>
          ))}
        </div>
      </ToolbarPopover>

      {banners.length > 0 ? (
        <div className="shrink-0 space-y-1 px-3 pb-1.5">
          {banners.map((text) => (
            <p key={text} className="rounded-lg bg-[color:var(--color-warning)]/12 px-2.5 py-1.5 text-[11px] leading-relaxed text-[color:var(--color-warning)]">
              {text}
            </p>
          ))}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 px-1 pb-2">
        {diffState === 'loading' ? (
          <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
        ) : diffState === 'error' ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-xs text-[color:var(--color-foreground)]">{t('localAgent.rail.diffFailed')}</p>
            <p className="text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{diff?.error ?? ''}</p>
            <button type="button" onClick={onBack} className="mt-1 inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
              {t('localAgent.rail.back')}
            </button>
          </div>
        ) : diff && diff.modified !== null ? (
          <DetailGitDiffEditor key={`${projectId}:${filePath}`} filePath={filePath} original={diff.original} modified={diff.modified} />
        ) : (
          <RailEmpty icon={<FilePenLine className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />} title={filePath} hint={t('localAgent.rail.modifiedUnavailable')} />
        )}
      </div>
    </section>
  )
}
