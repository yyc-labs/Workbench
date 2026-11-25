import * as fs from 'fs'
import * as path from 'path'
import { RUN_TASK_CONFIG_DIR_NAME } from '../../../shared/runTasks'
import { projectTranscriptsDirPath } from '../../../shared/transcript/transcript.projectFiles'

/** External writers may save in several chunks — debounce before rescanning. */
const FILES_WATCH_DEBOUNCE_MS = 500

/**
 * Watches each project's transcript directory (`​.yworkbench/transcripts`,
 * falling back to the `.yworkbench` root so the transcripts folder being
 * created later is also caught). Best-effort like RunTaskConfigWatcher:
 * failures are swallowed and the next rescan/ensureWatch retries.
 */
export class TranscriptFilesWatcher {
  private readonly watchers = new Map<string, Map<string, fs.FSWatcher>>()
  private readonly timers = new Map<string, NodeJS.Timeout>()

  constructor(private readonly onFilesChanged: (projectPath: string) => void) {}

  /** Attach watchers to any not-yet-watched transcript dirs (idempotent). */
  ensureWatch(projectPath: string): void {
    const candidates = [projectTranscriptsDirPath(projectPath), path.join(projectPath.replace(/[\\/]+$/, ''), RUN_TASK_CONFIG_DIR_NAME)]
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
          // Ignore editor temp files; anything else triggers a debounced rescan.
          if (fileName && /^[.~]/.test(fileName)) return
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
        // The transcripts directory may have appeared since the last attach.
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
