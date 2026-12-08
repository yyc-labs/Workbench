import type { Frame, FrameLocator, Locator, Page } from 'playwright-core'
import type { WaitTarget } from './types'

/**
 * 统一目标解析：ref / selector / role+name / label / text / placeholder / frame 链。
 * 每次评估从 DOM 重新查，不持有 ElementHandle；节点替换不影响 selector/role 定位。
 *
 * ref 的节点身份校验（snapshotId / REF_STALE）由调用方在等待开始前完成一次；
 * 这里只做稳定定位，避免每 tick 都走一遍快照校验。
 */
export interface TargetResolver {
  locate(target: WaitTarget): Locator
  /** 需要 snapshot 身份校验的动作路径（点击/输入等）。 */
  locateVerified(target: WaitTarget): Promise<Locator>
}

export interface TargetResolverDeps {
  page: Page
  snapshotId?: string
  resolveRef?: (snapshotId: string, ref: string) => Promise<Locator>
}

export class TargetResolveError extends Error {
  constructor(
    public readonly code: 'INVALID_ARGS' | 'TARGET_NOT_FOUND',
    message: string,
  ) {
    super(message)
  }
}

export function createTargetResolver(deps: TargetResolverDeps): TargetResolver {
  function rootFor(target: WaitTarget): Page | Frame | FrameLocator {
    let root: Page | Frame | FrameLocator = deps.page
    for (const frame of target.frame ?? []) {
      if (frame.selector) {
        root = root.frameLocator(frame.selector)
        continue
      }
      const frameRoot = root as unknown as { childFrames?: () => Frame[]; frames?: () => Frame[] }
      const candidates = typeof frameRoot.childFrames === 'function' ? frameRoot.childFrames() : typeof frameRoot.frames === 'function' ? frameRoot.frames() : null
      if (!candidates) throw new TargetResolveError('INVALID_ARGS', 'A frame without a selector must follow the main frame or a named frame.')
      const match = candidates.find((candidate) => (!frame.name || candidate.name() === frame.name) && (!frame.url || candidate.url() === frame.url))
      if (!match) throw new TargetResolveError('TARGET_NOT_FOUND', `Frame ${frame.name ?? frame.url ?? '(unnamed)'} was not found.`)
      root = match
    }
    return root
  }

  function locate(target: WaitTarget): Locator {
    if (target.ref) {
      if (target.frame && target.frame.length > 0) throw new TargetResolveError('INVALID_ARGS', 'ref targets cannot use a frame chain.')
      return deps.page.locator(`[data-agent-ref="${target.ref.replace(/"/g, '\\"')}"]`).first()
    }
    const root = rootFor(target)
    const exact = target.exact === true
    if (target.role && target.name) return root.getByRole(target.role as Parameters<Page['getByRole']>[0], { name: target.name, exact }).first()
    if (target.label) return root.getByLabel(target.label, { exact }).first()
    if (target.placeholder) return root.getByPlaceholder(target.placeholder, { exact }).first()
    if (target.text) return root.getByText(target.text, { exact }).first()
    if (target.selector) return root.locator(target.selector).first()
    throw new TargetResolveError('TARGET_NOT_FOUND', 'The wait target needs ref / selector / role+name / label / text / placeholder.')
  }

  async function locateVerified(target: WaitTarget): Promise<Locator> {
    if (target.ref) {
      if (!deps.snapshotId || !deps.resolveRef) throw new TargetResolveError('INVALID_ARGS', 'Using a ref requires snapshotId from browser_snapshot.')
      if (target.frame && target.frame.length > 0) throw new TargetResolveError('INVALID_ARGS', 'ref targets cannot use a frame chain.')
      return deps.resolveRef(deps.snapshotId, target.ref)
    }
    return locate(target)
  }

  return { locate, locateVerified }
}
