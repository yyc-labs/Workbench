/**
 * 首页左栏顶部的装饰插画：扇形工作区卡片 + 文件夹 + 运行/星芒点缀。
 * 颜色全部走主题 token（深浅主题自适应），纯装饰、不可交互。
 */
export function HomeWorkspaceGlyph() {
  return (
    <div aria-hidden className="mb-5 px-1">
      <svg viewBox="0 0 216 76" className="h-[64px] w-full max-w-[216px]">
        <defs>
          <linearGradient id="glyphFolder" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--color-primary)" />
            <stop offset="1" stopColor="color-mix(in srgb, var(--color-primary) 45%, white)" />
          </linearGradient>
          <radialGradient id="glyphGlow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="var(--color-primary)" stopOpacity="0.14" />
            <stop offset="1" stopColor="var(--color-primary)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx="104" cy="44" rx="92" ry="30" fill="url(#glyphGlow)" />
        <g transform="rotate(-14 60 44)">
          <rect x="34" y="22" width="52" height="40" rx="9" fill="var(--color-card-solid)" stroke="var(--color-border)" />
          <rect x="41" y="30" width="26" height="4" rx="2" fill="var(--color-border)" />
          <rect x="41" y="38" width="18" height="4" rx="2" fill="var(--color-border)" opacity="0.6" />
        </g>
        <g transform="rotate(-6 92 42)">
          <rect x="66" y="18" width="52" height="42" rx="9" fill="var(--color-card-solid)" stroke="var(--color-border)" />
          <rect x="73" y="26" width="30" height="4" rx="2" fill="var(--color-border)" />
          <rect x="73" y="34" width="20" height="4" rx="2" fill="var(--color-border)" opacity="0.6" />
        </g>
        <g transform="rotate(4 130 44)">
          <rect x="104" y="20" width="56" height="46" rx="10" fill="var(--color-card-solid)" stroke="var(--color-border)" />
          <path d="M112 34a3.5 3.5 0 0 1 3.5-3.5h8l3 3.5h13a3.5 3.5 0 0 1 3.5 3.5v13a3.5 3.5 0 0 1-3.5 3.5h-27a3.5 3.5 0 0 1-3.5-3.5z" fill="url(#glyphFolder)" />
          <path d="M112 38h34" stroke="white" strokeOpacity="0.55" strokeWidth="1.6" strokeLinecap="round" />
        </g>
        <path d="M176 20l1.9 4.4 4.4 1.9-4.4 1.9-1.9 4.4-1.9-4.4-4.4-1.9 4.4-1.9z" fill="var(--project-accent-violet)" />
        <path d="M28 18l1.4 3.2 3.2 1.4-3.2 1.4-1.4 3.2-1.4-3.2-3.2-1.4 3.2-1.4z" fill="var(--color-warning)" opacity="0.9" />
        <circle cx="192" cy="46" r="3.4" fill="var(--color-success)" />
        <circle cx="192" cy="46" r="7" fill="var(--color-success)" opacity="0.16" />
        <circle cx="18" cy="44" r="2.4" fill="var(--color-primary)" opacity="0.45" />
        <g fill="var(--color-border)">
          <circle cx="184" cy="62" r="1.8" />
          <circle cx="192" cy="62" r="1.8" />
          <circle cx="200" cy="62" r="1.8" />
        </g>
      </svg>
    </div>
  )
}
