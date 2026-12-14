/**
 * 应用层关闭码（4000–4999）：客户端据此区分「可以重连」与「必须停下来让用户处理」。
 * terminate（心跳超时、慢消费、发送失败）来不及发关闭帧，客户端只会看到 abnormal。
 */
export const REMOTE_CLOSE_CODES = {
  normal: 1000,
  abnormal: 1006,
  deviceRevoked: 4001,
  hostKeyChanged: 4002,
  gatewayStopping: 4003,
  sessionIdle: 4004,
  sessionExpired: 4005,
  protocolViolation: 4006,
  /** 客户端协议版本过旧：必须升级 App，不能靠重连解决。 */
  upgradeRequired: 4007,
} as const

export type RemoteCloseCode = (typeof REMOTE_CLOSE_CODES)[keyof typeof REMOTE_CLOSE_CODES]
