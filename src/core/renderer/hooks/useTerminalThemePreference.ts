import { useCallback, useEffect, useState } from 'react'
import { normalizeTerminalThemePreference, readTerminalThemePreference, saveTerminalThemePreference, subscribeTerminalThemePreference, type TerminalThemePreference } from '../lib/terminalPreferences'

/** 终端主题偏好（auto/light/dark），读取 localStorage 并随同窗口/跨窗口变更同步。 */
export function useTerminalThemePreference(): [TerminalThemePreference, (next: TerminalThemePreference) => void] {
  const [preference, setPreference] = useState<TerminalThemePreference>(() => readTerminalThemePreference())

  useEffect(() => subscribeTerminalThemePreference(() => setPreference(readTerminalThemePreference())), [])

  const updatePreference = useCallback((next: TerminalThemePreference) => {
    const normalized = normalizeTerminalThemePreference(next)
    setPreference(normalized)
    saveTerminalThemePreference(normalized)
  }, [])

  return [preference, updatePreference]
}
