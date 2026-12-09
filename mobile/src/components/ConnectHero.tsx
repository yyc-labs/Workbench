const FLOW_GRADIENT_ID = 'connect-hero-flow'

export function ConnectHero({ failed }: { failed: boolean }) {
  return (
    <div className={`scan-hero connect-hero${failed ? ' is-error' : ''}`} aria-hidden="true">
      <span className="connect-hero-glow" />
      <svg className="connect-hero-scene" viewBox="0 0 330 168" fill="none">
        <defs>
          <linearGradient id={FLOW_GRADIENT_ID} x1="104" y1="0" x2="234" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#0a84ff" stopOpacity="0" />
            <stop offset="0.5" stopColor="#6eb9ff" stopOpacity="1" />
            <stop offset="1" stopColor="#0a84ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="connect-hero-dev">
          <rect x="26" y="48" width="42" height="72" rx="10" />
          <path className="connect-hero-thin" d="M41 55.5h12" />
          <rect className="connect-hero-screen" x="32" y="61" width="30" height="45" rx="4" />
          <path className="connect-hero-thin" d="M42 113.5h10" />
        </g>
        <g className="connect-hero-dev">
          <rect x="242" y="50" width="78" height="52" rx="7" />
          <path d="M268 118h26M281 102v16" />
          <path className="connect-hero-code c1" d="M252 63h30" />
          <path className="connect-hero-code c2" d="M252 73h44" />
          <path className="connect-hero-code c3" d="M252 83h24" />
        </g>
        <path className="connect-hero-dash" d="M104 84H234" />
        <path className="connect-hero-flow" d="M104 84H234" stroke={`url(#${FLOW_GRADIENT_ID})`} />
        <path className="connect-hero-wave w1" d="M84.2 78.3A10 10 0 0 1 84.2 89.7" />
        <path className="connect-hero-wave w2" d="M89.9 74.2A17 17 0 0 1 89.9 93.8" />
        <path className="connect-hero-wave w3" d="M95.7 70.2A24 24 0 0 1 95.7 97.8" />
        <circle className="connect-hero-packet" cx="104" cy="84" r="2.6" />
        <path className="connect-hero-break" d="M104 84H141" />
        <path className="connect-hero-break" d="M175 84H234" />
        <g className="connect-hero-x">
          <circle cx="158" cy="84" r="13" />
          <path d="m153.5 79.5 9 9M162.5 79.5l-9 9" />
        </g>
      </svg>
    </div>
  )
}
