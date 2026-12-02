import type { StateCreator } from 'zustand'
import type { ShellPoolEvent, ShellPoolSlotSnapshot, ShellPoolTranscriptEntry } from '../../shared/shellPool'
import type { AppState } from './appStore.types'

/** Per-slot mirror transcript bounds (renderer memory only). */
const MAX_TRANSCRIPT_CHARS = 24_000
const MAX_TRANSCRIPT_ENTRIES = 400

function entrySize(entry: ShellPoolTranscriptEntry): number {
  switch (entry.kind) {
    case 'command':
      return entry.command.length + entry.cwd.length + 32
    case 'output':
      return entry.text.length
    case 'done':
      return 64
  }
}

function trimTranscript(entries: ShellPoolTranscriptEntry[]): ShellPoolTranscriptEntry[] {
  let total = 0
  let start = entries.length
  while (start > 0) {
    const size = entrySize(entries[start - 1])
    if (total + size > MAX_TRANSCRIPT_CHARS || entries.length - start >= MAX_TRANSCRIPT_ENTRIES) break
    total += size
    start -= 1
  }
  return start === 0 ? entries : entries.slice(start)
}

export type ShellPoolActionsSlice = Pick<AppState, 'shellPoolSlots' | 'shellPoolTranscripts' | 'applyShellPoolSnapshot' | 'applyShellPoolEvent' | 'stopAgentShellSlot'>

export const createShellPoolSlice: StateCreator<AppState, [], [], ShellPoolActionsSlice> = (set) => ({
  shellPoolSlots: {},
  shellPoolTranscripts: {},

  applyShellPoolSnapshot: (slots) => {
    const next: Record<string, ShellPoolSlotSnapshot> = {}
    for (const slot of slots) next[slot.slotKey] = slot
    set((state) => {
      const transcripts: Record<string, ShellPoolTranscriptEntry[]> = {}
      for (const key of Object.keys(state.shellPoolTranscripts)) {
        if (next[key]) transcripts[key] = state.shellPoolTranscripts[key]
      }
      return { shellPoolSlots: next, shellPoolTranscripts: transcripts }
    })
  },

  applyShellPoolEvent: (event) => {
    set((state) => {
      switch (event.kind) {
        case 'slot':
          return { shellPoolSlots: { ...state.shellPoolSlots, [event.slot.slotKey]: event.slot } }
        case 'slot-remove': {
          const slots = { ...state.shellPoolSlots }
          delete slots[event.slotKey]
          const transcripts = { ...state.shellPoolTranscripts }
          delete transcripts[event.slotKey]
          return { shellPoolSlots: slots, shellPoolTranscripts: transcripts }
        }
        case 'command': {
          const previous = state.shellPoolTranscripts[event.slotKey] ?? []
          return {
            shellPoolTranscripts: {
              ...state.shellPoolTranscripts,
              [event.slotKey]: trimTranscript([...previous, { kind: 'command', command: event.command, cwd: event.cwd, at: event.at }]),
            },
          }
        }
        case 'output': {
          const previous = state.shellPoolTranscripts[event.slotKey] ?? []
          return {
            shellPoolTranscripts: {
              ...state.shellPoolTranscripts,
              [event.slotKey]: trimTranscript([...previous, { kind: 'output', stream: event.stream, text: event.text, at: event.at }]),
            },
          }
        }
        case 'done': {
          const previous = state.shellPoolTranscripts[event.slotKey] ?? []
          return {
            shellPoolTranscripts: {
              ...state.shellPoolTranscripts,
              [event.slotKey]: trimTranscript([...previous, { kind: 'done', exitCode: event.exitCode, durationMs: event.durationMs, timedOut: event.timedOut, cancelled: event.cancelled, at: event.at }]),
            },
          }
        }
      }
    })
  },

  stopAgentShellSlot: async (slotKey) => {
    await window.electronAPI.stopAgentShellSlot(slotKey).catch(() => undefined)
  },
})
