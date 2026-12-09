export const SETTINGS_SECTIONS = ['general', 'shortcuts', 'agents', 'models', 'features', 'runtime', 'transcripts', 'extensions', 'data', 'logs', 'about', 'remote'] as const

export type Section = (typeof SETTINGS_SECTIONS)[number]

export const LEGACY_SETTINGS_SECTIONS = ['processes', 'agent-capability', 'local-agent', 'gateway', 'browser-ai', 'ai-connection', 'hooks', 'agent-logs', 'ai', 'rules', 'doc-link-library', 'quick-actions', 'session-providers'] as const

export type LegacySection = (typeof LEGACY_SETTINGS_SECTIONS)[number]

export type SettingsSectionAlias = 'ai-runtime' | 'codex'

export type SettingsRouteTarget = {
  section: Section
  initialTab?: string
}

export const DEFAULT_SETTINGS_SECTION: Section = 'general'

const legacyRouteBySection: Record<LegacySection, SettingsRouteTarget> = {
  processes: { section: 'runtime', initialTab: 'processes' },
  'agent-capability': { section: 'extensions', initialTab: 'capability' },
  'local-agent': { section: 'features', initialTab: 'local-agent' },
  gateway: { section: 'models', initialTab: 'gateway' },
  'browser-ai': { section: 'features', initialTab: 'browser-ai' },
  'ai-connection': { section: 'models', initialTab: 'connection' },
  hooks: { section: 'extensions', initialTab: 'hooks' },
  'agent-logs': { section: 'logs', initialTab: 'agent' },
  ai: { section: 'features', initialTab: 'commit' },
  rules: { section: 'extensions', initialTab: 'rules' },
  'doc-link-library': { section: 'extensions', initialTab: 'doc-library' },
  'quick-actions': { section: 'extensions', initialTab: 'quick-actions' },
  'session-providers': { section: 'features', initialTab: 'session-providers' },
}

export const SETTINGS_GROUPS: Array<{ key: 'basic' | 'ai' | 'workspace' | 'system'; sections: Section[] }> = [
  { key: 'basic', sections: ['general', 'shortcuts'] },
  { key: 'ai', sections: ['agents', 'models', 'features'] },
  { key: 'workspace', sections: ['runtime', 'transcripts'] },
  { key: 'system', sections: ['extensions', 'data', 'logs', 'about', 'remote'] },
]

export function isSettingsSection(value: string | undefined): value is Section {
  return typeof value === 'string' && SETTINGS_SECTIONS.includes(value as Section)
}

export function isLegacySettingsSection(value: string | undefined): value is LegacySection {
  return typeof value === 'string' && LEGACY_SETTINGS_SECTIONS.includes(value as LegacySection)
}

export function isSettingsSectionAlias(value: string | undefined): value is SettingsSectionAlias {
  return value === 'ai-runtime' || value === 'codex'
}

export function isSettingsRoute(value: string | undefined): boolean {
  return isSettingsSection(value) || isLegacySettingsSection(value) || isSettingsSectionAlias(value)
}

export function resolveSettingsRoute(value: string | undefined): SettingsRouteTarget | null {
  if (isSettingsSection(value)) return { section: value }
  if (isLegacySettingsSection(value)) return legacyRouteBySection[value]
  if (isSettingsSectionAlias(value)) return { section: 'agents', initialTab: value === 'codex' ? 'codex' : 'claude' }
  return null
}

export type ThemeMode = 'system' | 'light' | 'dark'
