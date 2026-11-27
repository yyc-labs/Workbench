import { FolderOpen, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AgentHistorySearchHit } from '../../../shared/types/agentHistory'
import { Input } from '../../components/ui/input'
import { useI18n } from '../../i18n'

interface GlobalSearchCardProps {
  /** Known projects for label resolution (renderer store snapshot). */
  projectNames: Map<string, string>
  currentProjectId: string
  onOpenResult: (projectId: string, sessionKey: string) => void
}

/** 跨项目会话全文搜索（searchAgentHistory 缺省 projectId = 全局，plan 20 D3）。 */
export function GlobalSearchCard({ projectNames, currentProjectId, onOpenResult }: GlobalSearchCardProps) {
  const { t, formatDateTime } = useI18n()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<AgentHistorySearchHit[] | null>(null)
  const [coveragePartial, setCoveragePartial] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      setHits(null)
      setCoveragePartial(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const timer = setTimeout(() => {
      void window.electronAPI
        .searchAgentHistory({ query: trimmed, limit: 60 })
        .then((result) => {
          if (cancelled) return
          setHits(result.hits)
          setCoveragePartial(result.coverage.status === 'partial')
        })
        .catch(() => {
          if (!cancelled) setHits([])
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  const grouped = useMemo(() => {
    if (!hits) return []
    const byProject = new Map<string, AgentHistorySearchHit[]>()
    for (const hit of hits) {
      const list = byProject.get(hit.projectId) ?? []
      list.push(hit)
      byProject.set(hit.projectId, list)
    }
    return [...byProject.entries()]
  }, [hits])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative shrink-0 border-b border-[color:var(--color-border)]/60 p-2.5">
        <Search className="pointer-events-none absolute left-5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        <Input value={query} autoFocus onChange={(event) => setQuery(event.target.value)} placeholder={t('agentHistory.globalSearch.placeholder')} textSize="xs" className="quiet-control h-8 rounded-full border-0 pl-9 pr-3 text-[color:var(--color-foreground)]" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading && (
          <p className="flex items-center justify-center gap-2 py-6 text-xs text-[color:var(--color-muted-foreground)]">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            {t('agentHistory.loading')}
          </p>
        )}
        {!loading && hits !== null && hits.length === 0 && <p className="py-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.globalSearch.empty')}</p>}
        {!loading && hits === null && <p className="px-3 py-6 text-center text-[11px] leading-5 text-[color:var(--color-muted-foreground)]/80">{t('agentHistory.globalSearch.hint')}</p>}
        {coveragePartial && <p className="px-3 pb-1.5 text-[11px] text-[color:var(--color-muted-foreground)]/75">{t('agentHistory.fulltextCoveragePartial')}</p>}
        <ul className="flex flex-col gap-1">
          {grouped.map(([projectId, projectHits]) => (
            <li key={projectId}>
              <p className="flex items-center gap-1.5 px-3 pb-1 pt-2 text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
                <FolderOpen className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                <span className="truncate">{projectNames.get(projectId) ?? projectId}</span>
                {projectId === currentProjectId && <span className="shrink-0 opacity-70">{t('agentHistory.globalSearch.current')}</span>}
              </p>
              <ul className="flex flex-col">
                {projectHits.map((hit) => (
                  <li key={hit.sessionKey}>
                    <button type="button" className="w-full rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]/70" onClick={() => onOpenResult(projectId, hit.sessionKey)}>
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-[color:var(--color-foreground)]">{hit.title ?? hit.sessionKey}</span>
                        <span className="shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{hit.provider}</span>
                        <span className="shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{formatDateTime(hit.updatedAt)}</span>
                      </span>
                      {hit.snippets[0] && <span className="mt-0.5 line-clamp-2 block text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{hit.snippets[0]}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
