import { ArrowLeft, FilePenLine, FilePlus2, Folder, FolderTree, RefreshCw } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentChangeDiffResult, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { useAppStore } from '../../stores/appStore'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { parentDirectory } from '../code/code.helpers'
import { FileViewerOpenButton } from '../code/viewers/fileViewerShared'
import { DetailGitDiffEditor } from '../detail/DetailGitDiffEditor'
import { ToolbarPopover } from '../sessions/ToolbarPopover'
import { isLocalAgentRunActive } from './agent.ui'
import { AgentFileCard } from './AgentFileCard'
import { type AggregatedSessionChange, aggregateSessionChanges } from './agentRail.changes'

type AgentChangesRailProps = {
  projectId: string
  projectPath: string
  /** 当前会话的全部轮次；无会话时传空数组。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
}

type DiffState = 'loading' | 'ready' | 'error'

/** 右 rail「审阅」：本会话 Agent 编辑过的文件列表，点开看「首次写入前 vs 当前磁盘」的 diff。 */
export function AgentChangesRail({ projectId, projectPath, turns, selectedThreadId }: AgentChangesRailProps) {
  const { t } = useI18n()
  const loadThread = useAppStore((state) => state.loadLocalAgentThread)
  const changes = useMemo(() => aggregateSessionChanges(projectId, turns), [projectId, turns])
  const latestTurn = turns[turns.length - 1] ?? null
  const running = latestTurn ? isLocalAgentRunActive(latestTurn.summary.status) : false

  const [selected, setSelected] = useState<AggregatedSessionChange | null>(null)
  const [diff, setDiff] = useState<LocalAgentChangeDiffResult | null>(null)
  const [diffState, setDiffState] = useState<DiffState>('loading')

  // 运行中 store 只 patch changeCount，changes 明细要重拉线程才会出现新文件。
  const changeCountSignal = latestTurn?.summary.changeCount ?? 0
  const prevSignalRef = useRef<number | null>(null)
  useEffect(() => {
    const prev = prevSignalRef.current
    prevSignalRef.current = changeCountSignal
    if (prev === null || prev === changeCountSignal || !selectedThreadId) return
    void loadThread(projectId, selectedThreadId)
  }, [changeCountSignal, loadThread, projectId, selectedThreadId])

  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setDiffState('loading')
    const startedAt = Date.now()
    console.log(`[agent-rail-changes] diff start ${selected.path} first=${selected.firstRunId}#${selected.firstSeq} last=${selected.lastRunId}#${selected.lastSeq}`)
    void window.electronAPI
      .getLocalAgentChangeDiff(projectId, selected.firstRunId, selected.firstSeq, selected.lastRunId, selected.lastSeq)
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
  }, [projectId, selected])

  if (selected) {
    return <ChangeDiffView projectId={projectId} projectPath={projectPath} selected={selected} diff={diff} diffState={diffState} changes={changes} onSelect={setSelected} onBack={() => setSelected(null)} />
  }

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-3">
        <FilePenLine className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />
        <span className="min-w-0 truncate text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.rail.reviewTitle')}</span>
        <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{changes.length}</span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Tooltip content={t('localAgent.rail.refresh')} delayMs={80}>
            <button
              type="button"
              disabled={!selectedThreadId}
              aria-label={t('localAgent.rail.refresh')}
              onClick={() => selectedThreadId && void loadThread(projectId, selectedThreadId)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-35"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-3 pt-1">
        {!selectedThreadId ? (
          <RailEmpty icon={<FilePenLine className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />} title={t('localAgent.rail.reviewNoThread')} hint={t('localAgent.rail.reviewNoThreadHint')} />
        ) : changes.length === 0 ? (
          <RailEmpty icon={<FilePenLine className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />} title={t('localAgent.rail.reviewEmpty')} hint={running ? t('localAgent.rail.reviewRunning') : t('localAgent.rail.reviewEmptyHint')} />
        ) : (
          changes.map((change) => {
            const Icon = change.kind === 'create' ? FilePlus2 : FilePenLine
            return (
              <AgentFileCard
                key={change.path}
                path={change.path}
                icon={<Icon className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
                onClick={() => setSelected(change)}
                trailing={
                  <>
                    {change.undone ? <span className="rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.undone')}</span> : null}
                    <span className="text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>
                    <span className="text-[10px] tabular-nums text-[color:var(--color-destructive)]">-{change.removed}</span>
                  </>
                }
              />
            )
          })
        )}
      </div>
    </section>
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
  onBack: () => void
}

function ChangeDiffView({ projectId, projectPath, selected, diff, diffState, changes, onSelect, onBack }: ChangeDiffViewProps) {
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
          draggable
          onDragStart={(event) => {
            if (writeProjectPathsToDataTransfer(event.dataTransfer, [filePath]) === 0) event.preventDefault()
          }}
          onDragEnd={endProjectPathDrag}
          className="min-w-0 flex-1 cursor-grab truncate font-mono text-[11px] text-[color:var(--color-foreground)] active:cursor-grabbing"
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
        {projectPath ? <FileViewerOpenButton projectPath={projectPath} relativePath={filePath} iconOnly /> : null}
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
                    draggable
                    onDragStart={(event) => {
                      if (writeProjectPathsToDataTransfer(event.dataTransfer, [change.path]) === 0) event.preventDefault()
                    }}
                    onDragEnd={endProjectPathDrag}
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
