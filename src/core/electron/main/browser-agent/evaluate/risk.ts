import type { BrowserRiskLevel } from '../risk'

export interface EvaluateRiskAssessment {
  level: BrowserRiskLevel
  reasons: string[]
}

interface RiskRule {
  pattern: RegExp
  level: BrowserRiskLevel
  reason: string
}

/**
 * 静态风险扫描：只升不降。基线就是 L2（每次 evaluate 在 ask 档都要确认），
 * 扫描结果只能把等级继续推高；它不能证明脚本“只读”。
 */
const RULES: readonly RiskRule[] = [
  { pattern: /\.submit\s*\(/i, level: 3, reason: 'form submit' },
  { pattern: /\bpayment\b|\bpurchase\b|\bpay\s*\(/i, level: 3, reason: 'payment' },
  { pattern: /\bdelete\b|\bremove\b|\brevoke\b|\bdeactivate\b|\bwithdraw\b|\btransfer\b/i, level: 3, reason: 'destructive verb' },
  { pattern: /\bfetch\s*\(|XMLHttpRequest|sendBeacon/i, level: 2, reason: 'network request' },
  { pattern: /\.click\s*\(|dispatchEvent\s*\(/i, level: 2, reason: 'synthesized interaction' },
  { pattern: /location\s*=|window\.open\s*\(/i, level: 3, reason: 'navigation / popup' },
  { pattern: /localStorage|sessionStorage|document\.cookie|indexedDB/i, level: 2, reason: 'storage / cookie access' },
]

export function assessEvaluateRisk(script: string): EvaluateRiskAssessment {
  const reasons: string[] = []
  let level: BrowserRiskLevel = 2
  for (const rule of RULES) {
    if (!rule.pattern.test(script)) continue
    reasons.push(rule.reason)
    if (rule.level > level) level = rule.level
  }
  return { level, reasons }
}
