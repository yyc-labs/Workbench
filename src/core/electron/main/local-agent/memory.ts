import { promises as fs } from 'node:fs'
import os from 'node:os'
import { buildMemoryRecordsSection, buildMemorySection, type LocalAgentMemoryEntry, parseMemoryDocument, projectMemoryFilePath, userMemoryFilePath } from '../../../shared/localAgent/memory'

/**
 * 读两份记忆并生成提示词里的段落。
 *
 * 只用主进程 `fs` 直读（不走文件工具）：记忆是提示词的一部分，不是工具调用结果。
 * 文件缺失/不可读一律当作「没有记忆」，绝不让记忆问题阻塞会话创建。
 *
 * 注意：**system prompt 不再包含任何记忆数据**（只有恒定的使用说明），
 * 两个文件路径与两份索引都进项目上下文消息——那份内容本来就按线程冻结。
 */

async function readEntries(filePath: string): Promise<LocalAgentMemoryEntry[]> {
  try {
    return parseMemoryDocument(await fs.readFile(filePath, 'utf8'))
  } catch {
    return []
  }
}

export async function buildLocalAgentMemorySection(projectPath: string, homeDir: string = os.homedir()): Promise<string> {
  const [projectEntries, userEntries] = await Promise.all([readEntries(projectMemoryFilePath(projectPath)), readEntries(userMemoryFilePath(homeDir))])
  return buildMemorySection({ projectPath, homeDir, projectEntries, userEntries })
}

/** 项目上下文消息里的记忆段：两个文件位置 + 两份索引（system 里只有恒定说明）。 */
export async function buildLocalAgentMemoryRecordsSection(projectPath: string, homeDir: string = os.homedir()): Promise<string> {
  const [projectEntries, userEntries] = await Promise.all([readEntries(projectMemoryFilePath(projectPath)), readEntries(userMemoryFilePath(homeDir))])
  return buildMemoryRecordsSection({ projectPath, homeDir, projectEntries, userEntries })
}
