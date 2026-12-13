/** 抽屉右栏常驻的顶层入口：路由列表按 id 取条目，路由历史按路径剔除重复项。 */
export const BIG_ROUTE_IDS = ['home', 'agents', 'preview', 'learning', 'settings-default'] as const

const BIG_ROUTE_PATHS = new Set(['/', '/agents', '/preview', '/learning'])

export function isBigRoutePath(pathname: string): boolean {
  return BIG_ROUTE_PATHS.has(pathname) || pathname.startsWith('/settings')
}
