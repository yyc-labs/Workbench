/**
 * Agent Shell Pool shared model.
 *
 * Process key convention: `${projectId}::agent::<slotId>` — a slot is one
 * long-lived pwsh/bash process that executes one approved command at a time.
 * The pool lives in the main process; the renderer only mirrors its state.
 */

export type ShellPoolSlotStatus = 'starting' | 'idle' | 'busy' | 'dead'

export interface ShellPoolSlotSnapshot {
  slotKey: string
  projectId: string
  slotId: number
  status: ShellPoolSlotStatus
  /** Command currently running (busy) or the last command that ran. */
  command: string | null
  cwd: string | null
  shell: string
  startedAt: number
  lastUsedAt: number
  exitCode: number | null
}

export type ShellPoolEvent =
  | { kind: 'slot'; slot: ShellPoolSlotSnapshot }
  | { kind: 'slot-remove'; slotKey: string }
  | { kind: 'command'; slotKey: string; command: string; cwd: string; at: number }
  | { kind: 'output'; slotKey: string; stream: 'stdout' | 'stderr'; text: string; at: number }
  | { kind: 'done'; slotKey: string; exitCode: number | null; durationMs: number; timedOut: boolean; cancelled: boolean; at: number }

export const SHELL_POOL_AGENT_MARKER = '::agent::'

/** Read-only mirror transcript for one slot (renderer state, not persisted). */
export type ShellPoolTranscriptEntry = { kind: 'command'; command: string; cwd: string; at: number } | { kind: 'output'; stream: 'stdout' | 'stderr'; text: string; at: number } | { kind: 'done'; exitCode: number | null; durationMs: number; timedOut: boolean; cancelled: boolean; at: number }

export function agentSlotProcessKey(projectId: string, slotId: number): string {
  return `${projectId}${SHELL_POOL_AGENT_MARKER}${slotId}`
}

export function parseAgentSlotProcessKey(processKey: string): { projectId: string; slotId: number } | null {
  const index = processKey.indexOf(SHELL_POOL_AGENT_MARKER)
  if (index <= 0 || index + SHELL_POOL_AGENT_MARKER.length >= processKey.length) return null
  const slotId = Number(processKey.slice(index + SHELL_POOL_AGENT_MARKER.length))
  if (!Number.isInteger(slotId) || slotId <= 0) return null
  return { projectId: processKey.slice(0, index), slotId }
}
