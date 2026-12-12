/** 浏览器副作用风险分级：脚本声明 + 宿主检测（+ 站点规则预留）取最高级，不追求全拦截。 */

export type BrowserRiskLevel = 0 | 1 | 2 | 3

export interface BrowserRiskAssessment {
  level: BrowserRiskLevel
  declared: BrowserRiskLevel
  detected: BrowserRiskLevel
  reasons: string[]
}

const HIGH_RISK_PATTERN = /(delete|remove|destroy|revoke|unsubscribe|deactivate|transfer|pay|payment|purchase|buy|order|refund|withdraw)\b/i
const MEDIUM_RISK_PATTERN = /(submit|send|post|publish|share|confirm|approve|apply|save|create|invite|follow)\b/i

function normalizeDeclared(value: unknown): BrowserRiskLevel {
  const num = Number(value)
  if (num >= 3) return 3
  if (num >= 2) return 2
  if (num >= 1) return 1
  return 0
}

/** 宿主可观测检测：只做保守的语义猜测，不能降低声明等级。 */
export function detectStepRisk(action: string, label: string | undefined, hasNavigation: boolean): BrowserRiskLevel {
  if (action === 'screenshot' || action === 'waitFor' || action === 'assertVisible' || action === 'assertText') return 0
  if (action === 'hover' || action === 'scroll') return 0
  if (action === 'fill' || action === 'fillFields') return 1
  if (action === 'select') return 1
  // 上传把本机文件交给页面：和 submit/share 同级，不静默发生。
  if (action === 'upload') return 2
  if (action === 'goto' || hasNavigation) return 1
  if (action === 'click' || action === 'press') {
    const text = label ?? ''
    if (HIGH_RISK_PATTERN.test(text)) return 3
    if (MEDIUM_RISK_PATTERN.test(text)) return 2
    return 1
  }
  return 1
}

export function assessBrowserRisk(input: { declared?: unknown; action: string; label?: string; hasNavigation?: boolean }): BrowserRiskAssessment {
  const declared = normalizeDeclared(input.declared)
  const detected = detectStepRisk(input.action, input.label, input.hasNavigation === true)
  const level = Math.max(declared, detected) as BrowserRiskLevel
  const reasons: string[] = []
  if (declared > 0) reasons.push(`declared L${declared}`)
  if (detected > 0) reasons.push(`detected L${detected}`)
  return { level, declared, detected, reasons }
}
