import { BookOpenText, Camera, History, Plus, Settings2, Sparkles } from 'lucide-react'
import { AppRouteHeader } from '../../../components/AppRouteHeader'
import { Button } from '../../../components/ui/button'
import { useI18n } from '../../../i18n'

type LearningCenterHeaderProps = {
  onBack: () => void
  onCreateNote: () => void
  onCreateSkill: () => void
  view: 'notes' | 'skills' | 'browser-tasks'
  onViewChange: (view: 'notes' | 'skills' | 'browser-tasks') => void
  onOpenBrowserAi: () => void
  onOpenBrowserAiPreferences: () => void
  onOpenBrowserScreenshot: () => void
}

export function LearningCenterHeader({ onBack, onCreateNote, onCreateSkill, view, onViewChange, onOpenBrowserAi, onOpenBrowserAiPreferences, onOpenBrowserScreenshot }: LearningCenterHeaderProps) {
  const { t } = useI18n()
  const primaryLabel = view === 'skills' ? t('learning.skills.create') : view === 'browser-tasks' ? t('learning.browserAi.historyNewTask') : t('learning.header.createNote')
  const primaryAction = view === 'skills' ? onCreateSkill : view === 'browser-tasks' ? onOpenBrowserAi : onCreateNote
  const views = [
    { value: 'notes' as const, label: t('learning.skills.viewNotes'), icon: BookOpenText },
    { value: 'skills' as const, label: t('learning.skills.viewSkills'), icon: Sparkles },
    { value: 'browser-tasks' as const, label: t('learning.skills.viewBrowserTasks'), icon: History },
  ]

  return (
    <AppRouteHeader
      title={t('common.learningCenter')}
      icon={
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px] bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]">
          <BookOpenText className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
      }
      onBack={onBack}
      cardLabel={t('common.pageActions')}
      renderCard={() => ({
        center: (
          <div className="quiet-control flex items-center gap-1 rounded-full border border-[color:var(--color-border)] p-1" role="tablist" aria-label={t('learning.toolbar.viewLabel')}>
            {views.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={view === value}
                title={label}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${view === value ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                onClick={() => onViewChange(value)}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="app-route-card__label">{label}</span>
              </button>
            ))}
          </div>
        ),
        end: (
          <>
            <Button size="sm" className="h-8 gap-1.5 rounded-full px-3 text-xs" onClick={primaryAction} title={primaryLabel} aria-label={primaryLabel}>
              <Plus className="h-3.5 w-3.5" />
              <span className="app-route-card__label">{primaryLabel}</span>
            </Button>
            <button
              type="button"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onOpenBrowserAi}
              title={t('learning.browserAi.open')}
              aria-label={t('learning.browserAi.open')}
            >
              <History className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onOpenBrowserAiPreferences}
              title={t('learning.toolbar.browserAiPreferences')}
              aria-label={t('learning.toolbar.browserAiPreferences')}
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onOpenBrowserScreenshot}
              title={t('learning.toolbar.browserScreenshot')}
              aria-label={t('learning.toolbar.browserScreenshot')}
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
          </>
        ),
      })}
    />
  )
}
