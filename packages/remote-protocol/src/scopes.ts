export const REMOTE_SCOPES = ['system:read', 'project:read', 'agent:read', 'transcript:read', 'agent:send', 'agent:cancel', 'approval:read', 'approval:respond'] as const

export type RemoteScope = (typeof REMOTE_SCOPES)[number]

export const DEFAULT_REMOTE_SCOPES: RemoteScope[] = ['system:read', 'project:read', 'agent:read', 'transcript:read', 'approval:read']

export const WRITE_REMOTE_SCOPES: RemoteScope[] = ['agent:send', 'agent:cancel', 'approval:respond']

export function isRemoteScope(value: unknown): value is RemoteScope {
  return typeof value === 'string' && (REMOTE_SCOPES as readonly string[]).includes(value)
}

export function normalizeRemoteScopes(value: unknown): RemoteScope[] {
  const list = Array.isArray(value) ? value : []
  const seen = new Set<RemoteScope>()
  for (const item of list) {
    if (isRemoteScope(item)) seen.add(item)
  }
  return REMOTE_SCOPES.filter((scope) => seen.has(scope))
}
