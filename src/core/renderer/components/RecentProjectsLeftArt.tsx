import { memo } from 'react'

/** 全部项目抽屉左翼的静态插画：两条柔和缎带 + 一根主色细线。纯装饰，不随悬浮项变化。 */
export const RecentProjectsLeftArt = memo(function RecentProjectsLeftArt() {
  return (
    <div className="recent-project-drawer-art" aria-hidden="true">
      <svg viewBox="0 0 240 620" preserveAspectRatio="xMidYMid slice" focusable="false">
        <g fill="none" strokeLinecap="round">
          <path d="M-10 246C50 168 96 264 144 198C176 152 208 146 250 118" stroke="currentColor" strokeOpacity={0.17} strokeWidth={26} />
          <path d="M-10 262C52 184 100 280 148 214C180 168 210 164 250 140" stroke="currentColor" strokeOpacity={0.1} strokeWidth={1.2} />
          <path d="M-10 352C50 274 96 370 144 304C176 258 208 252 250 224" stroke="var(--color-primary)" strokeOpacity={0.55} strokeWidth={3} />
          <path d="M-10 472C54 394 102 490 150 424C182 378 210 372 250 344" stroke="currentColor" strokeOpacity={0.11} strokeWidth={32} />
          <path d="M-10 488C56 410 104 506 152 440C184 394 212 390 250 362" stroke="currentColor" strokeOpacity={0.1} strokeWidth={1.2} />
        </g>
        <circle cx={44} cy={340} r={12} fill="var(--color-primary)" fillOpacity={0.14} />
        <circle cx={148} cy={304} r={9} fill="var(--color-primary)" fillOpacity={0.13} />
        <circle cx={196} cy={266} r={10} fill="var(--color-primary)" fillOpacity={0.11} />
        <g fill="currentColor" fillOpacity={0.16}>
          <circle cx={34} cy={214} r={1.6} />
          <circle cx={118} cy={204} r={1.2} />
          <circle cx={190} cy={182} r={1.4} />
          <circle cx={72} cy={392} r={1.4} />
          <circle cx={162} cy={366} r={1.2} />
          <circle cx={200} cy={336} r={1} />
          <circle cx={86} cy={500} r={1.2} />
        </g>
        <g stroke="currentColor" strokeOpacity={0.12} strokeWidth={1.2} strokeLinecap="round">
          <path d="M64 140h7M67.5 136.5v7" />
          <path d="M176 476h7M179.5 472.5v7" />
        </g>
        <g fill="currentColor" fillOpacity={0.12}>
          <circle cx={104} cy={552} r={1.6} />
          <circle cx={120} cy={552} r={1.6} fillOpacity={0.1} />
          <circle cx={136} cy={552} r={1.6} />
        </g>
      </svg>
    </div>
  )
})
