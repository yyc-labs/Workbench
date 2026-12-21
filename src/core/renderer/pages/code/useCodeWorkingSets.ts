import { useCallback, useEffect, useRef, useState } from 'react'
import {
  appendWorkingSetPaths as appendWorkingSetPathsModel,
  createWorkingSetId,
  deleteWorkingSet as deleteWorkingSetModel,
  getActiveWorkingSet,
  renameWorkingSet as renameWorkingSetModel,
  replaceWorkingSets,
  setActiveWorkingSet as setActiveWorkingSetModel,
  upsertWorkingSet,
  type WorkingSet,
  type WorkingSetsState,
} from './code.workingSets.model'
import { CODE_WORKING_SETS_PERSIST_DEBOUNCE_MS, readWorkingSets, writeWorkingSets } from './code.workingSets.storage'

type UseCodeWorkingSetsOptions = {
  projectId: string
}

export function useCodeWorkingSets({ projectId }: UseCodeWorkingSetsOptions) {
  const [state, setState] = useState<WorkingSetsState>(() => readWorkingSets(projectId))
  const stateRef = useRef(state)
  stateRef.current = state
  const lastProjectIdRef = useRef(projectId)

  const commit = useCallback((next: WorkingSetsState) => {
    stateRef.current = next
    setState(next)
  }, [])

  useEffect(() => {
    if (lastProjectIdRef.current === projectId) return
    lastProjectIdRef.current = projectId
    const loaded = readWorkingSets(projectId)
    stateRef.current = loaded
    setState(loaded)
  }, [projectId])

  useEffect(() => {
    if (lastProjectIdRef.current !== projectId) return
    const timer = window.setTimeout(() => {
      writeWorkingSets(projectId, state)
    }, CODE_WORKING_SETS_PERSIST_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [projectId, state])

  useEffect(() => {
    const flush = () => {
      if (lastProjectIdRef.current !== projectId) return
      writeWorkingSets(projectId, stateRef.current)
    }
    const onPageHide = () => flush()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      flush()
    }
  }, [projectId])

  const createWorkingSet = useCallback(
    (name: string, paths: readonly string[]): string | null => {
      const set: WorkingSet = { id: createWorkingSetId(), name, paths: [...paths] }
      const added = upsertWorkingSet(stateRef.current, set)
      if (added === stateRef.current) return null
      // 创建即激活：对应文件树「存为工作集」与工作区拖入「直接使用然后记录下来」。
      commit(setActiveWorkingSetModel(added, set.id))
      return set.id
    },
    [commit],
  )

  const appendWorkingSetPaths = useCallback(
    (id: string, paths: readonly string[]) => {
      const result = appendWorkingSetPathsModel(stateRef.current, id, paths)
      if (!result) return null
      if (result.state !== stateRef.current) commit(result.state)
      return { added: result.added, skipped: result.skipped }
    },
    [commit],
  )

  const renameWorkingSet = useCallback(
    (id: string, name: string) => {
      const next = renameWorkingSetModel(stateRef.current, id, name)
      if (next !== stateRef.current) commit(next)
    },
    [commit],
  )

  const deleteWorkingSet = useCallback(
    (id: string) => {
      const next = deleteWorkingSetModel(stateRef.current, id)
      if (next !== stateRef.current) commit(next)
    },
    [commit],
  )

  const setActiveWorkingSet = useCallback(
    (id: string | null) => {
      const next = setActiveWorkingSetModel(stateRef.current, id)
      if (next !== stateRef.current) commit(next)
    },
    [commit],
  )

  const saveWorkingSets = useCallback(
    (sets: readonly WorkingSet[]) => {
      const next = replaceWorkingSets(stateRef.current, sets)
      if (next.sets.length !== stateRef.current.sets.length || next.sets.some((set, index) => set !== stateRef.current.sets[index])) commit(next)
    },
    [commit],
  )

  return {
    state,
    activeWorkingSet: getActiveWorkingSet(state),
    createWorkingSet,
    appendWorkingSetPaths,
    renameWorkingSet,
    deleteWorkingSet,
    setActiveWorkingSet,
    saveWorkingSets,
  }
}

export type CodeWorkingSetsController = ReturnType<typeof useCodeWorkingSets>
