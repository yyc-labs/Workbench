import type { LocalAgentMainToWorker, LocalAgentWorkerToMain } from '../protocol'
import { createProjectRuntime, type ProjectRuntime } from './project-runtime'

type ParentPortLike = {
  postMessage: (message: unknown) => void
  on: (event: 'message', listener: (messageEvent: { data?: unknown }) => void) => void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort
if (!parentPort) {
  process.exit(1)
}

let runtime: ProjectRuntime | null = null

function post(message: LocalAgentWorkerToMain): void {
  parentPort?.postMessage(message)
}

function fatal(error: unknown): void {
  post({ type: 'fatal', error: error instanceof Error ? (error.stack ?? error.message) : String(error) })
}

process.on('uncaughtException', (error) => {
  fatal(error)
  process.exit(1)
})
process.on('unhandledRejection', (error) => {
  fatal(error)
  process.exit(1)
})

async function handle(message: LocalAgentMainToWorker): Promise<void> {
  switch (message.type) {
    case 'init': {
      runtime?.dispose()
      const init = message.init
      runtime = createProjectRuntime({
        projectId: init.projectId,
        projectPath: init.projectPath,
        userDataPath: init.userDataPath,
        emitEvent: (event) => post({ type: 'event', event }),
        postApproval: (approval) => post({ type: 'approval-request', approval }),
      })
      post({ type: 'ready' })
      return
    }
    case 'start': {
      if (!runtime) {
        post({ type: 'start-result', ok: false, error: 'Agent worker is not initialized.' })
        return
      }
      try {
        const result = await runtime.start(message.request)
        if (result.ok) post({ type: 'start-result', ok: true, runId: result.runId, threadId: result.threadId })
        else post({ type: 'start-result', ok: false, error: result.error })
      } catch (error) {
        post({ type: 'start-result', ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    case 'cancel': {
      runtime?.cancel()
      return
    }
    case 'approval-response': {
      runtime?.resolveApproval(message.approvalId, message.approved)
      return
    }
    case 'shutdown': {
      runtime?.dispose()
      runtime = null
      process.exit(0)
    }
  }
}

parentPort.on('message', (messageEvent) => {
  const message = (messageEvent && typeof messageEvent === 'object' && 'data' in messageEvent ? messageEvent.data : messageEvent) as LocalAgentMainToWorker
  if (!message || typeof message !== 'object' || !('type' in message)) return
  handle(message).catch((error) => fatal(error))
})
