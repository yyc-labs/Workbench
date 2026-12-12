import type { Locator } from 'playwright-core'
import { describeInteractionDelta } from './interaction-delta'
import type { InteractionSignature } from './snapshot-types'

/**
 * 点击「没有可见变化」之后的兜底。
 *
 * 实测形态（第七轮）：`input[role=combobox]` 第一次点击烧掉 8.3s 且页面毫无变化，隔 344ms 再点一次
 * 344ms 就成了。这种「首点无效」既可能是懒挂载/渲染晚一拍，也可能是点击处理挂在 selector 容器上、
 * 输入框自己只是个幌子。两种成因用同一套兜底覆盖：**同目标重试一次 → 逐层换祖先容器点一次**，
 * 都比让模型多发一轮工具调用便宜。
 *
 * 三条保守约束（避免兜底本身闯祸）：
 * - 只有「表单控件 / 下拉」才兜底：普通按钮再点一次可能重复提交，风险大于收益；
 * - 先等一拍再看一次签名：慢渲染也会看起来像没变化，此时补点击可能把开关一开一关；
 * - 祖先容器必须「只包着这一个控件」，且不前倾到 body/html：带兄弟输入框/按钮的容器是别处的动作。
 */

export type ClickFallbackCause = '' | 'retry' | 'ancestor'

export interface ClickEffect {
  /** 点击前后的差异描述；'' 表示没采到签名。 */
  effect: string
  /** 兜底救回来时说明是哪一步救的；没兜底或兜底也无效时为空。 */
  rescuedBy: ClickFallbackCause
  /** 是否真的做过兜底（兜底也无效时，用它告诉模型「点了确实没反应」）。 */
  retried: boolean
}

export interface ClickEffectInput {
  /** 首次点击的超时（与原来一样，不因为兜底而缩短）。 */
  timeoutMs: number
  clickCount?: number
  force?: boolean
  /** 首次点击后、读签名前的停等（服务层的 browser_click 原本有 150ms）。 */
  settleMs?: number
  /** 本次步骤/工具调用还剩多少预算；不够就不兜底。 */
  remainingMs: number
  click: (locator: Locator, options: { timeout: number; clickCount?: number; force?: boolean; position?: { x: number; y: number } }) => Promise<void>
  signature: () => Promise<InteractionSignature | null>
}

const NO_CHANGE = 'no visible change'
/** 慢渲染的宽限：先白等这一拍，再看一次签名，别急着补点击。 */
const RENDER_GRACE_MS = 250
/** 兜底至少要有这么多预算才做（否则宁可直接返回，把手感交给模型）。 */
const MIN_FALLBACK_BUDGET_MS = 2_000
/** 祖先容器最多上溯几层：超过两层的「容器」已经开始是表单本身了。 */
const MAX_ANCESTOR_HOPS = 2

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** 点击目标的可重试形态（从页面里采到的那点信息就够判）。 */
export interface ClickControlShape {
  tag: string
  /** input 的 type（缺省 text）；非 input 传空串。 */
  type: string
  role: string
  /** 带 aria-haspopup / aria-expanded 的下拉触发态。 */
  popup: boolean
}

/** 点一次就会变状态 / 弹系统对话框的 input：重试它们就是事故，统一排除。 */
const NON_RETRYABLE_INPUT_TYPES = new Set(['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'range', 'color'])

/**
 * 只对「表单控件 / 下拉」兜底。普通 button/a 点完没变化（例如「展开更多」其实没内容）
 * 再点一次是纯噪声；而「提交」被点两次是真实事故。
 *
 * 复选框 / 单选 / 文件选择 / 按钮类 input 也排除：一次点击就变状态或弹系统文件对话框，
 * 而它们往往本来就不会造成「可见变化」，重点一下等于把用户的操作撤销。
 */
export function isRetryableControl(shape: ClickControlShape): boolean {
  if (shape.role === 'combobox' || shape.popup) return true
  if (shape.tag === 'select' || shape.tag === 'textarea') return true
  if (shape.tag !== 'input') return false
  return !NON_RETRYABLE_INPUT_TYPES.has(shape.type)
}

async function isFormControl(locator: Locator): Promise<boolean> {
  const shape = await locator
    .evaluate(
      (element) => {
        const el = element as Element
        return {
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute('type') || 'text').toLowerCase(),
          role: (el.getAttribute('role') || '').toLowerCase(),
          popup: el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded'),
        }
      },
      undefined,
      { timeout: 1_000 },
    )
    .catch(() => null)
  if (!shape) return false
  return isRetryableControl(shape)
}

/**
 * 第 hop 层祖先容器 + 点击坐标。返回 null 表示「再往上就不是这个控件的事了」。
 *
 * 点击点取左上角内缩 6px 而不是中心：容器中心往往正落在里面的输入框上（点上去就是原来那一下，
 * 白费一次），左上角基本是容器的 padding。
 */
async function ancestorCandidate(locator: Locator, hop: number): Promise<{ locator: Locator; position: { x: number; y: number } } | null> {
  let node = locator
  for (let step = 0; step < hop; step += 1) node = node.locator('xpath=..').first()
  const shape = await node
    .evaluate(
      (element) => {
        const el = element as Element
        const rect = (el as HTMLElement).getBoundingClientRect?.()
        return {
          tag: el.tagName.toLowerCase(),
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
          // 容器里还包着别的交互控件（兄弟输入框 / 按钮）时不要替用户点：那是另一个动作。
          controls: el.querySelectorAll('input, select, textarea, button, a[href], [role="button"]').length,
        }
      },
      undefined,
      { timeout: 1_000 },
    )
    .catch(() => null)
  if (!shape) return null
  if (shape.tag === 'body' || shape.tag === 'html') return null
  if (shape.width < 8 || shape.height < 8) return null
  if (shape.controls > 1) return null
  return {
    locator: node,
    position: { x: shape.width > 16 ? 6 : Math.max(1, Math.round(shape.width / 2)), y: shape.height > 16 ? 6 : Math.max(1, Math.round(shape.height / 2)) },
  }
}

export async function clickWithNoChangeFallback(before: InteractionSignature | null, locator: Locator, input: ClickEffectInput): Promise<ClickEffect> {
  const read = () => input.signature().catch(() => null)
  // force 本来就是退路：force 都没变化时不再叠加兜底，避免把不可操作性当成「首点无效」。
  const forced = input.force === true
  const clickOptions = { timeout: input.timeoutMs, ...(input.clickCount ? { clickCount: input.clickCount } : {}), ...(forced ? { force: true } : {}) }
  await input.click(locator, clickOptions)
  if (input.settleMs) await sleep(input.settleMs)
  const first = await read()
  let effect = describeInteractionDelta(before, first)
  // 签名采不到（页面报错/已关闭）时不能断定「没变化」：没有基线就补点击，是在盲重点。
  if (!before || !first) return { effect, rescuedBy: '', retried: false }
  if (effect !== NO_CHANGE && effect !== '') return { effect, rescuedBy: '', retried: false }
  // 慢渲染会先看着像没变化：白等一拍再看，别用补点击去「修」一个只是还没画完的页面。
  await sleep(RENDER_GRACE_MS)
  effect = describeInteractionDelta(before, await read())
  if (effect !== NO_CHANGE && effect !== '') return { effect, rescuedBy: '', retried: false }
  if (forced) return { effect, rescuedBy: '', retried: false }
  if (input.remainingMs < MIN_FALLBACK_BUDGET_MS) return { effect, rescuedBy: '', retried: false }
  if (!(await isFormControl(locator))) return { effect, rescuedBy: '', retried: false }

  const attemptTimeout = Math.max(600, Math.min(1_500, input.remainingMs - 600))
  // ① 同一个目标再点一次：实测里第一次点击落在还没挂载好的节点上，重试就成。
  const retried = await input
    .click(locator, { timeout: attemptTimeout })
    .then(() => true)
    .catch(() => false)
  if (retried) {
    effect = describeInteractionDelta(before, await read())
    if (effect !== NO_CHANGE && effect !== '') return { effect, rescuedBy: 'retry', retried: true }
  }
  // ② 换祖先容器：自定义下拉的点击处理常挂在 selector 容器上，里面的 input 只是个幌子。
  for (let hop = 1; hop <= MAX_ANCESTOR_HOPS; hop += 1) {
    const candidate = await ancestorCandidate(locator, hop)
    if (!candidate) break
    const clicked = await input
      .click(candidate.locator, { timeout: attemptTimeout, position: candidate.position })
      .then(() => true)
      .catch(() => false)
    if (!clicked) continue
    effect = describeInteractionDelta(before, await read())
    if (effect !== NO_CHANGE && effect !== '') return { effect, rescuedBy: 'ancestor', retried: true }
  }
  return { effect, rescuedBy: '', retried: true }
}

/**
 * 摘要里缀在效果后面的那一句：只有真做过兜底才出现。
 * 兜底无效时也要说出来——「点了确实没反应」和「没采到签名」是两种完全不同的下一步。
 */
export function describeClickRetry(result: ClickEffect): string {
  if (!result.retried) return ''
  if (result.rescuedBy === 'retry') return '(retried after no visible change)'
  if (result.rescuedBy === 'ancestor') return '(retried on the ancestor container)'
  return '· still no visible change after retry'
}
