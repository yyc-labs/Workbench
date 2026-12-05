import type { StateCreator } from 'zustand'
import type { ApprovalEvent } from '../../shared/approval/types'
import type { AppState } from './appStore.types'

export type ApprovalSlice = Pick<AppState, 'approvalRequests' | 'approvalsLoaded' | 'loadApprovals' | 'respondApproval' | 'applyApprovalEvent'>

export const createApprovalSlice: StateCreator<AppState, [], [], ApprovalSlice> = (set) => ({
  approvalRequests: [],
  approvalsLoaded: false,

  loadApprovals: async () => {
    const requests = await window.electronAPI.listApprovals()
    set({ approvalRequests: requests, approvalsLoaded: true })
    return requests
  },

  respondApproval: async (id, approved, remember, answers, supplement) => {
    const note = supplement?.trim()
    const ok = await window.electronAPI.respondApproval({ id, approved, remember: approved && remember === true, ...(answers !== undefined ? { answers } : {}), ...(note ? { supplement: note } : {}) })
    if (ok) {
      set((state) => ({ approvalRequests: state.approvalRequests.filter((request) => request.id !== id) }))
    }
    return ok
  },

  applyApprovalEvent: (event: ApprovalEvent) => {
    set((state) => {
      if (event.kind === 'requested') {
        const rest = state.approvalRequests.filter((request) => request.id !== event.request.id)
        return { approvalRequests: [...rest, event.request] }
      }
      return { approvalRequests: state.approvalRequests.filter((request) => request.id !== event.id) }
    })
  },
})
