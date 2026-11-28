import { createContext, type ReactNode, useCallback, useContext, useState } from 'react'
import { createPortal } from 'react-dom'

export type AppHeaderSlotName = 'identity' | 'meta' | 'start' | 'actions'

type AppHeaderSlotElements = Record<AppHeaderSlotName, HTMLDivElement | null>
type AppHeaderSlotRegistrar = (slot: AppHeaderSlotName, element: HTMLDivElement | null) => void

const SlotRegistrarContext = createContext<AppHeaderSlotRegistrar | null>(null)
const SlotElementsContext = createContext<AppHeaderSlotElements>({ identity: null, meta: null, start: null, actions: null })

/**
 * Lets project routes render their header content inside the app window chrome
 * instead of stacking a second header row over the page content.
 */
export function AppHeaderSlotsProvider({ children }: { children: ReactNode }) {
  const [elements, setElements] = useState<AppHeaderSlotElements>({ identity: null, meta: null, start: null, actions: null })
  const register = useCallback<AppHeaderSlotRegistrar>((slot, element) => {
    setElements((prev) => (prev[slot] === element ? prev : { ...prev, [slot]: element }))
  }, [])

  return (
    <SlotRegistrarContext.Provider value={register}>
      <SlotElementsContext.Provider value={elements}>{children}</SlotElementsContext.Provider>
    </SlotRegistrarContext.Provider>
  )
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
