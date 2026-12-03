/**
 * 后台访问闸：启动扫描、回填、清理、定时刷新等「自动行为」在遍历项目路径做 fs/git
 * 访问前必须先过这里。`\\wsl.localhost` / `\\wsl$` 共享哪怕只 readdir 一次也会冷启动发行版。
 * 用户主动打开项目/会话属于前台意图，不受此闸限制（允许直接唤醒 WSL）。
 */
import { wslDistroFromUncPath } from '../../infrastructure/environment/wsl'
import { wslBridge } from './wsl-bridge'

/** 运行态缓存 TTL：一轮批处理共用一次 wsl.exe 探测，避免每个项目各起一个进程。 */
const DISTRO_RUNNING_TTL_MS = 5_000
const distroRunningCache = new Map<string, { running: boolean; checkedAt: number }>()

/** 发行版当前是否在运行（短 TTL 缓存）。 */
export function isWslDistroRunning(distro?: string): boolean {
  if (process.platform !== 'win32') return false
  const target = (distro?.trim() || wslBridge.getDistro()).toLowerCase()
  const now = Date.now()
  const cached = distroRunningCache.get(target)
  if (cached && now - cached.checkedAt < DISTRO_RUNNING_TTL_MS) return cached.running
  const running = wslBridge.isDistroRunning(target)
  distroRunningCache.set(target, { running, checkedAt: now })
  return running
}

/** 路径是否落在休眠的 WSL 发行版上（UNC 一碰就冷启动）。 */
export function isAsleepWslPath(pathValue: string): boolean {
  const distro = wslDistroFromUncPath(pathValue)
  return distro !== null && !isWslDistroRunning(distro)
}

/** 后台自动行为能否访问该路径；用户主动操作不要用它拦截。 */
export function isBackgroundAccessAllowed(pathValue: string): boolean {
  return !isAsleepWslPath(pathValue)
}
