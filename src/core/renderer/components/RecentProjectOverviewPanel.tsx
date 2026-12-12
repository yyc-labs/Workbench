import { ArrowRight, Folder, Pencil, Terminal } from 'lucide-react'
import { memo, useMemo, useRef } from 'react'
import type { ProjectInfo } from '../../shared/types'
import { resolveProjectAccentKey } from '../../shared/types/project'
import { useAiRuntimeProfileActions } from '../hooks/useAiRuntimeProfileActions'
import { useProjectPanelContextMenu } from '../hooks/useProjectPanelContextMenu'
import { useI18n, useLocale } from '../i18n'
import { middleTruncatePath, projectDisplayName, projectDisplayType } from '../lib/projectDisplay'
import { formatRecentProjectOpened } from '../lib/recentProjectTime'
import { useAppStore } from '../stores/appStore'

type RecentProjectOverviewPanelProps = {
  project: ProjectInfo
  /** wing：抽屉左翼卡片组；strip：窄窗顶部身份横条。 */
  variant: 'wing' | 'strip'
  isCurrentProject: boolean
  onEnterProject: () => void
  onOpenTerminal: () => void
  onEditMetadata: () => void
  onOpenContextMenu: (x: number, y: number) => void
}

/** 全部项目抽屉左翼：项目身份、进入/终端动作与概览元信息；窄窗时压缩为顶部横条。 */
export const RecentProjectOverviewPanel = memo(function RecentProjectOverviewPanel({ project, variant, isCurrentProject, onEnterProject, onOpenTerminal, onEditMetadata, onOpenContextMenu }: RecentProjectOverviewPanelProps) {
  const { t } = useI18n()
  const locale = useLocale()
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const { currentRuntimeProfileLabel, defaultRuntimeProfileLabel, hasProjectAiRuntimeOverride } = useAiRuntimeProfileActions(project)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useProjectPanelContextMenu(panelRef, onOpenContextMenu)

  const accent = `var(--project-accent-${resolveProjectAccentKey(project)})`
  const displayName = projectDisplayName(project)
  const typeLabel = projectDisplayType(project) || t('project.unknownType')
  const folder = project.folderId ? folders.find((item) => item.id === project.folderId) : undefined
  const projectTags = useMemo(() => (project.tagIds ?? []).map((tagId) => tags.find((tag) => tag.id === tagId)).filter((tag): tag is NonNullable<typeof tag> => Boolean(tag)), [project.tagIds, tags])
  const tagsText = projectTags.length > 0 ? projectTags.map((tag) => tag.name).join(' · ') : t('common.noTags')
  const openedLabel = formatRecentProjectOpened(project.lastOpened, locale, {
    today: t('common.recentProjectsToday'),
    yesterday: t('common.recentProjectsYesterday'),
    notOpened: t('common.notOpened'),
    unknown: t('common.unknownTime'),
  })
  const aiProfileLabel = hasProjectAiRuntimeOverride ? currentRuntimeProfileLabel : `${t('common.default')} · ${defaultRuntimeProfileLabel}`
  const aiProfileShort = hasProjectAiRuntimeOverride ? currentRuntimeProfileLabel : defaultRuntimeProfileLabel
  const folderLabel = folder?.name ?? t('common.uncategorized')

  if (variant === 'strip') {
    return (
      <div className="recent-project-narrow-ident">
        <span className="recent-project-narrow-tile" style={{ color: accent, background: `color-mix(in srgb, ${accent} 13%, transparent)` }}>
          <Folder className="h-3 w-3" strokeWidth={1.7} />
        </span>
        <span className="recent-project-narrow-name" title={project.path}>
          {displayName}
        </span>
        {project.pinned && <span className="recent-project-rail-pin" title={t('common.pinned')} />}
        <span className="recent-project-narrow-facts">
          <span>{openedLabel}</span>
          <i>·</i>
          <span>{folderLabel}</span>
          <i>·</i>
          <span>{tagsText}</span>
          <i>·</i>
          <span>{aiProfileShort}</span>
        </span>
      </div>
    )
  }

  return (
    <aside ref={panelRef} className="recent-project-wing recent-project-wing--left">
      <section className="recent-project-wing-card">
        <div className="recent-project-detail-ident">
          <span className="recent-project-detail-tile" style={{ color: accent, background: `color-mix(in srgb, ${accent} 13%, transparent)` }}>
            <Folder className="h-5 w-5" strokeWidth={1.7} />
          </span>
          <div className="recent-project-detail-ident-main">
            <div className="recent-project-detail-name-row">
              <span className="recent-project-detail-name" title={displayName}>
                {displayName}
              </span>
              {isCurrentProject && <span className="recent-project-detail-current">{t('common.recentProjectsCurrent')}</span>}
              {project.pinned && (
                <span className="recent-project-detail-pin" title={t('common.pinned')}>
                  <i />
                  {t('common.pinned')}
                </span>
              )}
            </div>
            <div className="recent-project-detail-sub">
              <span className="recent-project-detail-path" title={project.path}>
                {middleTruncatePath(project.path, 40, 16)}
              </span>
              <span className="recent-project-detail-sep">·</span>
              <span className="recent-project-detail-meta">{typeLabel}</span>
              {project.packageManager && (
                <>
                  <span className="recent-project-detail-sep">·</span>
                  <span className="recent-project-detail-meta">{project.packageManager}</span>
                </>
              )}
            </div>
          </div>
          <button type="button" className="recent-project-detail-icon" title={t('common.projectInfo')} onClick={onEditMetadata}>
            <Pencil className="h-3 w-3" />
          </button>
        </div>
        <div className="recent-project-detail-actions">
          <button type="button" className="recent-project-detail-primary" onClick={onEnterProject}>
            {t('common.recentProjectsEnter')}
            <ArrowRight className="h-3 w-3" />
          </button>
          <button type="button" className="recent-project-detail-ghost" onClick={onOpenTerminal}>
            <Terminal className="h-3 w-3" />
            {t('common.terminal')}
          </button>
        </div>
      </section>

      <section className="recent-project-wing-card">
        <div className="recent-project-detail-section-label">{t('common.recentProjectsOverview')}</div>
        <div className="recent-project-detail-facts">
          <div className="recent-project-detail-fact">
            <span className="recent-project-detail-fact-label">{t('common.recentlyOpened')}</span>
            <span className="recent-project-detail-fact-value">{openedLabel}</span>
          </div>
          <div className="recent-project-detail-fact">
            <span className="recent-project-detail-fact-label">{t('common.recentProjectsCategory')}</span>
            <span className="recent-project-detail-fact-value">
              <i className="recent-project-detail-fact-dot" style={{ background: folder?.color || 'var(--color-muted-foreground)' }} />
              <span>{folderLabel}</span>
            </span>
          </div>
          <div className="recent-project-detail-fact">
            <span className="recent-project-detail-fact-label">{t('common.tags')}</span>
            <span className="recent-project-detail-fact-value" title={projectTags.map((tag) => tag.name).join(' · ')}>
              {tagsText}
            </span>
          </div>
          <div className="recent-project-detail-fact">
            <span className="recent-project-detail-fact-label">{t('common.recentProjectsAiProfile')}</span>
            <span className="recent-project-detail-fact-value" title={aiProfileLabel}>
              {aiProfileLabel}
            </span>
          </div>
        </div>
      </section>
    </aside>
  )
})
