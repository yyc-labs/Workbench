import { hostName, type RemoteRouterDeps } from '../context'

/** activeSessions 由服务层注入真实连接数，控制器不自己估算。 */
export function makeSystemController(getActiveSessions: () => number) {
  return async (deps: RemoteRouterDeps) => {
    const runs = await deps.localAgent.listRuns()
    const runningRuns = runs.filter((run) => run.status === 'running' || run.status === 'waiting-approval' || run.status === 'retrying' || run.status === 'queued').length
    return {
      hostId: deps.hostId,
      hostName: hostName(),
      platform: process.platform,
      appVersion: deps.appVersion,
      uptimeSec: Math.floor(process.uptime()),
      activeSessions: getActiveSessions(),
      runningRuns,
      serverTime: (deps.now ?? Date.now)(),
    }
  }
}
