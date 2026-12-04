import path from 'node:path'

/**
 * 内置 Agent 的数据根解析。
 *
 * 新位置在用户 home 下，**不随应用安装位置/版本迁移**：换版本、重装、换便携目录都还在。
 * 旧位置在 userData 下，会随应用数据一起走；它只作为一次性搬迁的来源保留，不再写入。
 */

/** home 下的应用数据目录：与项目内 `.yworkbench` 同名不同义（那是仓库自己的数据）。 */
export const LOCAL_AGENT_HOME_DIR_NAME = '.yworkbench'
export const LOCAL_AGENT_DATA_DIR_NAME = 'local-agent'

/** 新位置：`<home>/.yworkbench/local-agent`。 */
export function resolveLocalAgentDataRoot(homeDir: string): string {
  return path.join(homeDir, LOCAL_AGENT_HOME_DIR_NAME, LOCAL_AGENT_DATA_DIR_NAME)
}

/** 旧位置：`<userData>/local-agent`。只用于读取搬迁来源。 */
export function resolveLegacyLocalAgentDataRoot(userDataPath: string): string {
  return path.join(userDataPath, LOCAL_AGENT_DATA_DIR_NAME)
}
