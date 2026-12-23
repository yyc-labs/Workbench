import { useMemo } from 'react'
import { useI18n } from '../../i18n'
import { buildTerminalCollectionModel, type CollectionTerminalItem } from '../../lib/terminalCollectionModel'
import { useAppStore } from '../../stores/appStore'

/** 单个项目的托管终端清单（与 Ctrl+J 集合面板同源同序，含自定义标题/排序/启动中占位/Agent shell）。 */
export function useProjectTerminals(projectId: string | null | undefined): CollectionTerminalItem[] {
  const { t } = useI18n()
  const inventory = useAppStore((s) => s.terminalInventory)
  const projects = useAppStore((s) => s.projects)
  const processes = useAppStore((s) => s.processes)
  const runTaskStates = useAppStore((s) => s.runTaskStates)
  const runTaskConfigs = useAppStore((s) => s.runTaskConfigs)
  const pendingTerminals = useAppStore((s) => s.collectionPendingTerminals)
  const shellPoolSlots = useAppStore((s) => s.shellPoolSlots)

  return useMemo(() => {
    if (!projectId) return []
    const model = buildTerminalCollectionModel({
      inventory,
      projects,
      routeProjectId: projectId,
      processes,
      runTaskStates,
      runTaskConfigs,
      titles: Object.fromEntries(projects.map((project) => [project.id, project.terminalDock?.titles ?? {}])),
      orders: Object.fromEntries(projects.map((project) => [project.id, project.terminalDock?.order ?? []])),
      pendingTerminals,
      agentShells: Object.values(shellPoolSlots),
      ordinalLabels: {
        script: (token) => t('terminalCollection.scriptOrdinal', { n: token }),
        terminal: (token) => t('terminalCollection.terminalOrdinal', { n: token }),
        agent: (token) => t('terminalCollection.agentOrdinal', { n: token }),
      },
    })
    return model.groups.find((group) => group.projectId === projectId)?.terminals ?? []
  }, [inventory, pendingTerminals, processes, projectId, projects, runTaskConfigs, runTaskStates, shellPoolSlots, t])
}

export type ProjectTerminals = ReturnType<typeof useProjectTerminals>
