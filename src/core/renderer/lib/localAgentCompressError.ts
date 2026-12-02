import type { LocalAgentCompressResult } from '../../shared/localAgent/types'

type Translate = (key: string) => string

export type LocalAgentCompressNotice = {
  kind: 'info' | 'error'
  title: string
  description?: string
}

/**
 * 压缩被跳过或失败时的通知内容。'nothing-to-compress' 表示当前会话还没有更早的轮次
 * 可归纳（压缩只作用于当前轮之前的对话），不是故障，用信息提示说明规则即可。
 */
export function resolveLocalAgentCompressNotice(result: LocalAgentCompressResult, t: Translate): LocalAgentCompressNotice {
  if (result.errorCode === 'nothing-to-compress') {
    return { kind: 'info', title: t('localAgent.context.nothingToCompress'), description: t('localAgent.context.errors.nothing-to-compress') }
  }
  const description = result.errorCode && result.errorCode !== 'failed' ? t(`localAgent.context.errors.${result.errorCode}`) : result.error
  return { kind: 'error', title: t('localAgent.context.compressFailed'), description }
}
