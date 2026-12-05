import { Trash2 } from 'lucide-react'
import type { AiProviderPreset } from '../../../../shared/aiProviderPresets'
import { Button } from '../../../components/ui/button'
import { useI18n } from '../../../i18n'

type AiProviderPresetLibraryProps = {
  presets: AiProviderPreset[]
  onApply: (preset: AiProviderPreset) => void
  onDelete: (preset: AiProviderPreset) => void
}

/** 供应商库卡片：内置供应商 + 自己保存的供应商，一键带出协议 / Base URL / 模型。 */
function AiProviderPresetLibrary({ presets, onApply, onDelete }: AiProviderPresetLibraryProps) {
  const { t } = useI18n()

  return (
    <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.modelHub.presetLibraryTitle')}</h3>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetLibraryDescription')}</p>
        </div>
        <span className="shrink-0 rounded-full bg-[color:var(--color-background-sunken)]/80 px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetKeyOnlyBadge')}</span>
      </div>

      {presets.length === 0 ? (
        <p className="mt-5 rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-6 text-center text-sm text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetLibraryEmpty')}</p>
      ) : (
        <div className="mt-4 flex max-h-[320px] flex-col gap-2 overflow-y-auto overscroll-contain pr-1.5">
          {presets.map((preset) => (
            <div key={preset.id} className="flex flex-wrap items-center gap-3 rounded-[18px] border px-4 py-3" style={{ borderColor: 'var(--color-border)' }}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-[color:var(--color-foreground)]">{preset.name}</p>
                  <span className="rounded-full bg-[color:var(--color-background-sunken)]/80 px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{preset.builtin ? t('settings.modelHub.presetBuiltin') : t('settings.modelHub.presetCustom')}</span>
                  <span className="rounded-full bg-[color:var(--color-background-sunken)]/80 px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{preset.protocol}</span>
                </div>
                <p className="mt-1 truncate text-xs leading-5 text-[color:var(--color-muted-foreground)]">
                  {preset.models.length > 0 ? `${preset.models.join(' · ')} · ` : ''}
                  {preset.baseUrl || '—'}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button variant="outline" className="h-8 rounded-full px-3 text-[11px]" onClick={() => onApply(preset)}>
                  {t('settings.modelHub.presetApply')}
                </Button>
                {!preset.builtin && (
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-[color:var(--color-destructive)]" onClick={() => onDelete(preset)} aria-label={t('settings.modelHub.delete')}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export { AiProviderPresetLibrary }
