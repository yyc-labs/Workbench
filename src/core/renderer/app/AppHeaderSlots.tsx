import { createContext, type Dispatch, type ReactNode, type SetStateAction, useCallback, useContext, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export type AppHeaderSlotName = 'identity' | 'meta' | 'start' | 'actions'

type AppHeaderSlotElements = Record<AppHeaderSlotName, HTMLDivElement | null>
type AppHeaderSlotRegistrar = (slot: AppHeaderSlotName, element: HTMLDivElement | null) => void

const SlotRegistrarContext = createContext<AppHeaderSlotRegistrar | null>(null)
const SlotElementsContext = createContext<AppHeaderSlotElements>({ identity: null, meta: null, start: null, actions: null })
const HeaderUnsavedContext = createContext<[boolean, Dispatch<SetStateAction<boolean>>] | null>(null)

/**
 * Lets project routes render their header content inside the app window chrome
 * instead of stacking a second header row over the page content.
 */
export function AppHeaderSlotsProvider({ children }: { children: ReactNode }) {
  const [elements, setElements] = useState<AppHeaderSlotElements>({ identity: null, meta: null, start: null, actions: null })
  const [headerUnsaved, setHeaderUnsaved] = useState(false)
  const register = useCallback<AppHeaderSlotRegistrar>((slot, element) => {
    setElements((prev) => (prev[slot] === element ? prev : { ...prev, [slot]: element }))
  }, [])

  return (
    <HeaderUnsavedContext.Provider value={[headerUnsaved, setHeaderUnsaved]}>
      <SlotRegistrarContext.Provider value={register}>
        <SlotElementsContext.Provider value={elements}>{children}</SlotElementsContext.Provider>
      </SlotRegistrarContext.Provider>
    </HeaderUnsavedContext.Provider>
  )
}

export function useHeaderUnsaved(): boolean {
  return useContext(HeaderUnsavedContext)?.[0] ?? false
}

/** 路由页把当前文件的未保存状态同步到应用头部；组件卸载时自动清除。 */
export function useSetHeaderUnsaved(unsaved: boolean) {
  const setHeaderUnsaved = useContext(HeaderUnsavedContext)?.[1]
  useEffect(() => {
    setHeaderUnsaved?.(unsaved)
  }, [setHeaderUnsaved, unsaved])
  useEffect(() => () => setHeaderUnsaved?.(false), [setHeaderUnsaved])
}

/** Slot host rendered by the window title bar; route pages portal into it. */
export function AppHeaderSlotTarget({ slot, className }: { slot: AppHeaderSlotName; className?: string }) {
  const register = useContext(SlotRegistrarContext)
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      register?.(slot, element)
    },
    [register, slot],
  )

  return <div ref={setRef} className={className} />
}

export function AppHeaderPortal({ slot, children }: { slot: AppHeaderSlotName; children: ReactNode }) {
  const target = useContext(SlotElementsContext)[slot]
  if (!target) return null
  return createPortal(children, target)
}
