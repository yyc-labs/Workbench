/**
 * 自定义 ACP Agent 导入（设置 → Agent → ACP）：解析规则已下沉到 shared/acpAgents，
 * 与主进程 `agent_servers.json` 读取共用同一份实现。
 */

export type { AcpAgentsImportResult } from '../../../shared/acpAgents'
export { acpAgentIdFor, mergeAcpAgents, parseAcpAgentsJson, slugifyAcpAgentId } from '../../../shared/acpAgents'
