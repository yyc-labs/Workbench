/**
 * Host 终端输出分片的有序缓冲（docs/reference/agent-runtime-architecture.md §6.1 / §8.1）。
 *
 * Agent 侧输出可能乱序或重复到达；这里按 (terminalId, seq) 去重并等待缺口补齐，
 * 由 Host Terminal 在 drain 后按顺序交给 Agent / 展示层。
 */
export interface TerminalOutputFragment {
  terminalId: string
  seq: number
  data: string
  /** 分片携带的退出码：出现即表示终端已结束输出 */
  exitCode?: number
}

export class TerminalUpdateBuffer {
  private readonly nextSeq = new Map<string, number>()
  private readonly fragments = new Map<string, Map<number, TerminalOutputFragment>>()

  /** 默认从 0 开始等待；若协议从 1 起始，创建时显式传入。 */
  begin(terminalId: string, startSeq = 0): void {
    this.nextSeq.set(terminalId, Math.max(0, Math.floor(startSeq)))
    this.fragments.set(terminalId, new Map())
  }

  push(fragment: TerminalOutputFragment): void {
    if (!this.fragments.has(fragment.terminalId)) this.begin(fragment.terminalId)
    if (!Number.isInteger(fragment.seq) || fragment.seq < 0) return
    const expected = this.nextSeq.get(fragment.terminalId) ?? 0
    if (fragment.seq < expected) return
    const bucket = this.fragments.get(fragment.terminalId) as Map<number, TerminalOutputFragment>
    if (!bucket.has(fragment.seq)) bucket.set(fragment.seq, fragment)
  }

  /** 取出当前连续可用的分片；缺口处停下，等待后续分片。 */
  drain(terminalId: string): TerminalOutputFragment[] {
    const bucket = this.fragments.get(terminalId)
    if (!bucket) return []
    let expected = this.nextSeq.get(terminalId) ?? 0
    const out: TerminalOutputFragment[] = []
    while (bucket.has(expected)) {
      out.push(bucket.get(expected) as TerminalOutputFragment)
      bucket.delete(expected)
      expected += 1
    }
    this.nextSeq.set(terminalId, expected)
    return out
  }

  hasPending(terminalId: string): boolean {
    return (this.fragments.get(terminalId)?.size ?? 0) > 0
  }

  drop(terminalId: string): void {
    this.fragments.delete(terminalId)
    this.nextSeq.delete(terminalId)
  }

  clear(): void {
    this.fragments.clear()
    this.nextSeq.clear()
  }

  get usage(): { terminals: number; pendingFragments: number } {
    let pendingFragments = 0
    for (const bucket of this.fragments.values()) pendingFragments += bucket.size
    return { terminals: this.fragments.size, pendingFragments }
  }
}
