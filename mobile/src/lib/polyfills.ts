/**
 * 老 WebView 的运行时补齐。
 *
 * Chrome 83（部分 Android WebView）缺 ES2021/ES2022 的几个方法，Markdown 解析链
 * （react-markdown → micromark/property-information）会直接抛 `Object.hasOwn is not a
 * function`，整页白屏。这里只补方法本身，不改变现代浏览器的行为；构建目标虽然已降到
 * es2019，但 esbuild 只转语法、不补 JS 内置对象。
 */
type AnyRecord = Record<string, unknown>

export function installRuntimePolyfills(): void {
  const objectCtor = Object as unknown as AnyRecord
  if (typeof objectCtor.hasOwn !== 'function') {
    objectCtor.hasOwn = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key)
  }

  const arrayProto = Array.prototype as unknown as AnyRecord
  if (typeof arrayProto.at !== 'function') {
    arrayProto.at = function at(this: unknown[], index: number) {
      const length = this.length
      const offset = Math.trunc(index) || 0
      const resolved = offset < 0 ? length + offset : offset
      return resolved < 0 || resolved >= length ? undefined : this[resolved]
    }
  }
  if (typeof arrayProto.findLast !== 'function') {
    arrayProto.findLast = function findLast<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown): T | undefined {
      for (let index = this.length - 1; index >= 0; index -= 1) {
        if (predicate(this[index], index, this)) return this[index]
      }
      return undefined
    }
  }
  if (typeof arrayProto.findLastIndex !== 'function') {
    arrayProto.findLastIndex = function findLastIndex<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown): number {
      for (let index = this.length - 1; index >= 0; index -= 1) {
        if (predicate(this[index], index, this)) return index
      }
      return -1
    }
  }

  const stringProto = String.prototype as unknown as AnyRecord
  if (typeof stringProto.replaceAll !== 'function') {
    stringProto.replaceAll = function replaceAll(this: string, search: string | RegExp, replacement: string) {
      if (search instanceof RegExp) return this.replace(search, replacement)
      return this.split(search).join(replacement)
    }
  }
}
