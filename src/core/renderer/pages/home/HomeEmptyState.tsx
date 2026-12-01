import { FileType2, FolderPlus, Plus } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { useI18n } from '../../i18n'

type HomeEmptyStateProps = {
  onAddFolder: () => void
  onOpenFilePreview: () => void
}

function HomeEmptyState({ onAddFolder, onOpenFilePreview }: HomeEmptyStateProps) {
  const { t } = useI18n()

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
      <div className="flex flex-col items-center gap-8 max-w-md text-center px-8">
        <div className="w-24 h-24 rounded-[32px] border flex items-center justify-center surface-card" style={{ borderColor: 'var(--color-border)' }}>
          <FolderPlus className="w-11 h-11 text-[color:var(--color-muted-foreground)]" strokeWidth={1.35} />
        </div>
        <div>
          <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-[color:var(--color-foreground)] mb-3">{t('home.emptyTitle')}</h1>
          <p className="text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('home.emptyDescription')}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button onClick={onAddFolder} className="gap-2 rounded-full h-11 px-6 bg-primary hover:bg-primary-hover text-white shadow-sm" size="lg">
            <Plus className="w-4 h-4" strokeWidth={1.8} />
            {t('common.addProjectFolder')}
          </Button>
          <Button onClick={onOpenFilePreview} variant="outline" className="gap-2 rounded-full h-11 px-5" size="lg">
            <FileType2 className="w-4 h-4" strokeWidth={1.8} />
            {t('filePreview.open')}
          </Button>
        </div>
        <p className="text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('home.supportedStacks')}</p>
      </div>
    </div>
  )
}

export { HomeEmptyState }
