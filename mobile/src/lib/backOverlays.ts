const closers: Array<() => void> = []

/** 登记一个可被系统返回键先消费的弹层；返回注销函数。 */
export function pushBackOverlay(close: () => void): () => void {
  closers.push(close)
  return () => {
    const index = closers.lastIndexOf(close)
    if (index >= 0) closers.splice(index, 1)
  }
}

export function dismissTopBackOverlay(): boolean {
  const close = closers[closers.length - 1]
  if (!close) return false
  close()
  return true
}
