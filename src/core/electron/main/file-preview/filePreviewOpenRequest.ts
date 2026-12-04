import { existsSync } from 'node:fs'
import path from 'node:path'
import { isPreviewableFilePath } from '../../../shared/filePreviewRules'
import { normalizeFilePreviewPath } from './filePreviewExtensions'

const IGNORED_FLAGS = new Set(['--hidden', '--silent', '--autostart', '--no-sandbox'])

export function parseFilePreviewOpenRequest(argv: readonly string[]): string | null {
  let candidate: string | null = null
  for (const argument of argv) {
    if (!argument || IGNORED_FLAGS.has(argument) || argument.startsWith('--')) continue
    if (path.isAbsolute(argument) && isPreviewableFilePath(argument) && existsSync(argument)) candidate = path.resolve(argument)
  }
  return candidate
}

export class FilePreviewOpenRequestStore {
  private pendingPath: string | null = null

  set(filePath: string): void {
    this.pendingPath = filePath
  }

  setFromArgv(argv: readonly string[]): string | null {
    const path = parseFilePreviewOpenRequest(argv)
    if (path) this.pendingPath = path
    return path
  }

  consume(): { path: string } | null {
    if (!this.pendingPath) return null
    const path = this.pendingPath
    this.pendingPath = null
    return { path }
  }

  /** 当待处理路径与给定路径一致时清除，避免历史移除后重新进入页面又把它加载回来。 */
  clearForPath(filePath: string): void {
    if (!this.pendingPath || typeof filePath !== 'string' || !filePath) return
    if (normalizeFilePreviewPath(this.pendingPath) === normalizeFilePreviewPath(filePath)) {
      this.pendingPath = null
    }
  }
}
