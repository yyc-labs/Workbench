import * as fs from 'node:fs'
import * as path from 'node:path'
import { projectRequirementsDirPath } from '../../../shared/requirement/requirement.rules'
import { RUN_TASK_CONFIG_DIR_NAME } from '../../../shared/runTasks'

/** External writers save in chunks — debounce before notifying, same budget as the transcript watcher. */
const FILES_WATCH_DEBOUNCE_MS = 500

/**
 * Watches each project's `.yworkbench/requirements` directory (plus the
 * `.yworkbench` root so the directory appearing later is also caught).
 * Best-effort: failures are swallowed and the next ensureWatch retries.
 */
export class RequirementFilesWatcher {
  private readonly watchers = new Map<string, Map<string, fs.FSWatcher>>()
  private readonly timers = new Map<string, NodeJS.Timeout>()

  constructor(private readonly onFilesChanged: (projectPath: string) => void) {}

  ensureWatch(projectPath: string): void {
    const candidates = [projectRequirementsDirPath(projectPath), path.join(projectPath.replace(/[\\/]+$/, ''), RUN_TASK_CONFIG_DIR_NAME)]
    let attached = this.watchers.get(projectPath)
    if (!attached) {
      attached = new Map()
      this.watchers.set(projectPath, attached)
    }

    for (const dirPath of candidates) {
      if (attached.has(dirPath)) continue
      try {
        if (!fs.existsSync(dirPath)) continue
        const watcher = fs.watch(dirPath, (_event, fileName) => {
          if (fileName && /^[~.]/.test(fileName) && !fileName.startsWith('.gitignore')) return
          this.scheduleNotify(projectPath)
        })
        watcher.on('error', () => {
          try {
            watcher.close()
          } catch {
            /* already gone */
          }
          attached?.delete(dirPath)
        })
        attached.set(dirPath, watcher)
      } catch {
        // Watching is best-effort — skip this directory.
      }
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const attached of this.watchers.values()) {
      for (const watcher of attached.values()) {
        try {
          watcher.close()
        } catch {
          /* already gone */
        }
      }
    }
    this.watchers.clear()
  }

  private scheduleNotify(projectPath: string): void {
    const existing = this.timers.get(projectPath)
    if (existing) clearTimeout(existing)
    this.timers.set(
      projectPath,
      setTimeout(() => {
        this.timers.delete(projectPath)
        this.ensureWatch(projectPath)
        try {
          this.onFilesChanged(projectPath)
        } catch {
          /* listener failure must not break the watcher */
        }
      }, FILES_WATCH_DEBOUNCE_MS),
    )
  }
}
