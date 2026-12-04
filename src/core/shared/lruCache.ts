/**
 * 极简 LRU（Map 插入顺序即最近使用顺序）：get 命中后重新插入，set 超限时淘汰最旧一项。
 *
 * 主进程与 renderer 都有一批「只写不删」的常驻缓存（run 序号、消息指纹、路径存在性……），
 * 长会话项目下会单调增长；统一用这个几十行的实现套上上限，避免各写一套淘汰逻辑。
 */
export class LruCache<K, V> {
  private readonly store = new Map<K, V>()

  constructor(private readonly maxEntries: number) {
    if (!Number.isFinite(maxEntries) || maxEntries < 1) throw new Error('LruCache maxEntries must be a positive number.')
  }

  get size(): number {
    return this.store.size
  }

  get(key: K): V | undefined {
    const value = this.store.get(key)
    if (value === undefined && !this.store.has(key)) return undefined
    // 命中即刷新顺序。
    this.store.delete(key)
    this.store.set(key, value as V)
    return value as V
  }

  has(key: K): boolean {
    return this.store.has(key)
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) this.store.delete(key)
    this.store.set(key, value)
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next()
      if (oldest.done) break
      this.store.delete(oldest.value)
    }
  }

  delete(key: K): boolean {
    return this.store.delete(key)
  }

  clear(): void {
    this.store.clear()
  }

  keys(): IterableIterator<K> {
    return this.store.keys()
  }

  entries(): IterableIterator<[K, V]> {
    return this.store.entries()
  }
}
