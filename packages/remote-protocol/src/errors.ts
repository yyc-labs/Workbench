export const REMOTE_ERROR_CODES = [
  'AUTH_REQUIRED',
  'AUTH_FAILED',
  'AUTH_TIMEOUT',
  'SESSION_EXPIRED',
  'PERMISSION_DENIED',
  'DESKTOP_CONFIRMATION_REQUIRED',
  'RATE_LIMITED',
  'PAYLOAD_TOO_LARGE',
  'INVALID_PARAMS',
  'UNKNOWN_METHOD',
  'NOT_FOUND',
  'CONFLICT',
  'DUPLICATE_REQUEST',
  'STALE_SEQUENCE',
  'PROTOCOL_VIOLATION',
  'UPGRADE_REQUIRED',
  'HOST_KEY_CHANGED',
  'INTERNAL',
] as const

export type RemoteErrorCode = (typeof REMOTE_ERROR_CODES)[number]

export type RemoteErrorPayload = {
  code: RemoteErrorCode
  message: string
}

export function isRemoteErrorCode(value: unknown): value is RemoteErrorCode {
  return typeof value === 'string' && (REMOTE_ERROR_CODES as readonly string[]).includes(value)
}

/** 客户端本地错误：不在远程协议里传输，只用于界面提示。 */
export const CLIENT_ERROR_CODES = ['LOCAL_NETWORK_PERMISSION_DENIED', 'TLS_PINNING_FAILED', 'HOSTNAME_MISMATCH', 'CERTIFICATE_UNTRUSTED', 'NETWORK_UNREACHABLE'] as const

export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number]

export class RemoteProtocolError extends Error {
  readonly code: RemoteErrorCode

  constructor(code: RemoteErrorCode, message: string) {
    super(message)
    this.name = 'RemoteProtocolError'
    this.code = code
  }
}
