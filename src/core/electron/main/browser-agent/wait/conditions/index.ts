import type { WaitCondition } from '../types'
import { DomQuietCondition, NetworkQuietCondition, WebSocketQuietCondition } from './activity'
import type { WaitConditionInstance } from './common'
import { ElementCondition } from './element'
import { DownloadCondition, PopupCondition, ResponseCondition } from './events'
import { LoadStateCondition, UrlCondition } from './navigation'
import { TextCondition, TextLengthCondition } from './text'
import { TextStableCondition } from './text-stable'

export type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'
export { fingerprintText, targetSignature } from './common'

export function createCondition(condition: WaitCondition): WaitConditionInstance {
  switch (condition.type) {
    case 'element':
      return new ElementCondition(condition.target, condition.state)
    case 'text':
      return new TextCondition(condition.target, condition.match, condition.value)
    case 'textLength':
      return new TextLengthCondition(condition.target, condition.greaterThan, condition.lessThan)
    case 'textStable':
      return new TextStableCondition(condition.target, condition.stableMs ?? 1_200, condition.requireActivity === true, condition.startTimeoutMs ?? 20_000)
    case 'domQuiet':
      return new DomQuietCondition(condition.target, condition.quietMs ?? 800)
    case 'networkQuiet':
      return new NetworkQuietCondition(condition.quietMs ?? 800, condition.includeTypes)
    case 'websocketQuiet':
      return new WebSocketQuietCondition(condition.quietMs ?? 800)
    case 'url':
      return new UrlCondition(condition.match, condition.value)
    case 'loadState':
      return new LoadStateCondition(condition.state)
    case 'response':
      return new ResponseCondition(condition.url, condition.method, condition.status, condition.lookbackMs ?? 2_000)
    case 'download':
      return new DownloadCondition(condition.filenamePattern)
    case 'popup':
      return new PopupCondition(condition.urlPattern)
  }
}
