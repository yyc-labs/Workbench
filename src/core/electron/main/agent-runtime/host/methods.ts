/**
 * ACP Client（Host）方法名（docs/reference/agent-runtime-architecture.md §8.1）。
 *
 * 必须与官方 schema 逐字一致；别名只用于兼容历史客户端/旧 SDK。
 * 新增 Host 方法时先在这里登记，再在 HostServices 分派，避免字符串各写一份。
 */
export const HOST_METHODS = {
  fsReadTextFile: 'fs/read_text_file',
  fsWriteTextFile: 'fs/write_text_file',
  terminalCreate: 'terminal/create',
  terminalOutput: 'terminal/output',
  terminalWaitForExit: 'terminal/wait_for_exit',
  terminalKill: 'terminal/kill',
  terminalRelease: 'terminal/release',
  mcpServers: 'mcp/servers',
} as const

/** 历史名称：部分 ACP 客户端/SDK 曾发 release_terminal，统一映射到官方方法。 */
const HOST_METHOD_ALIASES: Readonly<Record<string, string>> = {
  'terminal/release_terminal': HOST_METHODS.terminalRelease,
}

export function normalizeHostMethod(method: string): string {
  return HOST_METHOD_ALIASES[method] ?? method
}
