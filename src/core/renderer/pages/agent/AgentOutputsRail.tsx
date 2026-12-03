import { ArrowLeft, FilePlus2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { RequirementFilePreview } from '../requirements/RequirementFilePreview'
import { AgentFileCard } from './AgentFileCard'
import { type AggregatedSessionChange, aggregateSessionChanges } from './agentRail.changes'

type AgentOutputsRailProps = {
  projectId: string
  projectPath: string
  /** 当前会话的全部轮次；无会话时传空数组。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
}

/**
 * 右 rail「产出」：本会话模型**新建**的文件（kind=create，撤销过的不算）。
 * 点开直接预览文件内容（文档/计划等产出物），与「审阅」的 diff 视图区分。
 */
export function AgentOutputsRail({ projectId, projectPath, turns, selectedThreadId }: AgentOutputsRailProps) {
  const { t } = useI18n()
  const outputs = useMemo(() => aggregateSessionChanges(projectId, turns).filter((change) => change.kind === 'create' && !change.undone), [projectId, turns])
  const [selected, setSelected] = useState<AggregatedSessionChange | null>(null)

  if (selected) {
    return (
      <section className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-1 px-2.5 pb-1.5 pt-3">
          <Tooltip content={t('localAgent.rail.back')} delayMs={80}>
            <button
              type="button"
              aria-label={t('localAgent.rail.back')}
              onClick={() => setSelected(null)}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          <span
            draggable
            onDragStart={(event) => {
              if (writeProjectPathsToDataTransfer(event.dataTransfer, [selected.path]) === 0) event.preventDefault()
            }}
            onDragEnd={endProjectPathDrag}
            className="min-w-0 flex-1 cursor-grab truncate font-mono text-[11px] text-[color:var(--color-foreground)] active:cursor-grabbing"
            title={selected.path}
          >
            {selected.path}
          </span>
        </div>
        <div className="min-h-0 flex-1 px-2 pb-2">
          <RequirementFilePreview
            key={selected.path}
            projectPath={projectPath}
            relativePath={selected.path}
            onRevealFolder={(relativePath) => {
              void window.electronAPI.revealProjectFileInFileManager(projectPath, relativePath)
            }}
            onOpenInCodePage={(relativePath) => {
              void window.electronAPI.openProjectFilePath(projectPath, relativePath)
            }}
            t={t}
          />
        </div>
      </section>
    )
  }

  const isEmpty = outputs.length === 0
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-3">
        <FilePlus2 className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />
        <span className="min-w-0 truncate text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.rail.outputsTitle')}</span>
        <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{outputs.length}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-3 pt-1">
        {!selectedThreadId || isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-5 text-center">
            <FilePlus2 className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
            <p className="text-xs text-[color:var(--color-foreground)]">{selectedThreadId ? t('localAgent.rail.outputsEmpty') : t('localAgent.rail.outputsNoThread')}</p>
            <p className="text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{selectedThreadId ? t('localAgent.rail.outputsEmptyHint') : t('localAgent.rail.outputsNoThreadHint')}</p>
          </div>
        ) : (
          outputs.map((change) => (
            <AgentFileCard
              key={change.path}
              path={change.path}
              icon={<FilePlus2 className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
              onClick={() => setSelected(change)}
              trailing={<span className="text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>}
            />
          ))
        )}
      </div>
    </section>
  )
}
