import { BotMessageSquare } from 'lucide-react'
import { useI18n } from '../../i18n'

type AgentEmptyHeroProps = {
  projectName?: string | null
}

export function AgentEmptyHero({ projectName }: AgentEmptyHeroProps) {
  const { t, locale } = useI18n()
  const compactSpace = locale === 'zh-CN'
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-24">
      <div className="flex h-14 w-14 items-center justify-center rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] shadow-[0_10px_30px_-18px_rgba(0,0,0,0.45)]">
        <BotMessageSquare className="h-6 w-6 text-[color:var(--color-foreground)]" strokeWidth={1.5} />
      </div>
      <h1 className="mt-5 max-w-[760px] text-center text-[26px] font-medium leading-[1.5] tracking-[-0.02em] text-[color:var(--color-foreground)]">
        {projectName ? (
          <>
            {t('localAgent.heroPrefix')}
            {compactSpace ? null : ' '}
            <span className="underline decoration-[color:var(--color-border)] decoration-dotted underline-offset-[6px]">{projectName}</span>
            {compactSpace ? null : ' '}
            {t('localAgent.heroSuffix')}
          </>
        ) : (
          t('localAgent.heroNoProject')
        )}
      </h1>
    </div>
  )
}
