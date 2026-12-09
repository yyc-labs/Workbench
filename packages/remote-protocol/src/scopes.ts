export const REMOTE_SCOPES = ['system:read', 'project:read', 'project:files:read', 'agent:read', 'transcript:read', 'agent:send', 'agent:cancel', 'approval:read', 'approval:respond'] as const

export type RemoteScope = (typeof REMOTE_SCOPES)[number]

/**
 * 默认授予的只读集合。
 *
 * `project:files:read` 刻意**不在**默认集合里：文件正文的敏感度高于项目元数据，
 * 允许「只看项目列表与会话、不读源码」的设备存在（见 docs/todo/27 §4.1 Q1）。
 */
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
