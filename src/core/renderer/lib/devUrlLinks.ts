import type { RunTaskConfigFile, RunTaskProgressEvent } from '../../shared/runTasks'
import { getActiveRunTaskLinks } from '../../shared/runTasks'
import type { UrlPopoverItem } from '../components/UrlPopover'

type DevUrlLinkItemsOptions = {
  /** 旧式单命令进程发布的 URL（不属于任何运行任务）。 */
  processUrls: string[]
  /** 这批 URL 的来源标签，来自 `project.devUrlDefaultTerminal`。 */
  processLabel: string
  runTaskConfig: RunTaskConfigFile | null | undefined
  runTaskStates: RunTaskProgressEvent['tasks'] | undefined
}

/**
 * 启动链接弹层条目：标题显示链接来自哪个终端，副行显示 URL 本身。
 * 顺序沿用 `getActiveRunTaskLinks`（primaryUrl 任务优先），再补旧式进程 URL，
 * 与 `useProjectDevUrlLauncher` 首选打开的那条保持一致。
 */
export function buildDevUrlLinkItems({ processUrls, processLabel, runTaskConfig, runTaskStates }: DevUrlLinkItemsOptions): UrlPopoverItem[] {
  const tasks = runTaskConfig?.tasks ?? []
  const taskNameById = new Map(tasks.map((task) => [task.id, task.name.trim() || task.id]))
  const items: UrlPopoverItem[] = []
  const seen = new Set<string>()
  const push = (url: string, label: string) => {
    if (!url || seen.has(url)) return
    seen.add(url)
    items.push({ url, label, description: url, copyValue: url, kind: 'url' })
  }
  for (const link of getActiveRunTaskLinks(runTaskConfig, runTaskStates)) {
    // 没有配置文件时任务列表是旧式单命令合成的 default 任务，来源即项目默认终端。
    push(link.url, taskNameById.get(link.taskId) ?? (tasks.length === 0 ? processLabel : link.taskId))
  }
  for (const url of processUrls) {
    push(url, processLabel)
  }
  return items
}
