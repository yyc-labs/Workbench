import { promises as fs } from 'node:fs'
import os from 'node:os'
import { buildMemorySection, type LocalAgentMemoryEntry, parseMemoryDocument, projectMemoryFilePath, userMemoryFilePath } from '../../../shared/localAgent/memory'

/**
 * 读记忆并生成系统提示词里的那段索引。
 *
 * 只用主进程 `fs` 直读（不走文件工具）：记忆是提示词的一部分，不是工具调用结果。
 * 文件缺失/不可读一律当作「没有记忆」，绝不让记忆问题阻塞会话创建。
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
