import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import { listRemoteDirectory, readRemoteFileBytesChunk, readRemoteFileChunk } from '../../../project-file/remote-files-service'
import { ProjectFileServiceError } from '../../../project-file/shared'
import { resolveRemoteProjectPath } from '../../files/project-path-lookup'
import type { RemoteConnection } from '../../gateway/connection'
import type { RemoteRouterDeps } from '../context'

function requireProjectPath(deps: RemoteRouterDeps, projectId: string): string {
  const projectPath = resolveRemoteProjectPath(deps.loadConfig(), projectId)
  if (!projectPath) throw new RemoteProtocolError('NOT_FOUND', 'Project not found.')
  return projectPath
}

/** 文件域错误 → 协议错误码：手机端据此区分「没这个项目/文件」与「参数非法」。 */
function toRemoteError(error: unknown): RemoteProtocolError {
  if (error instanceof RemoteProtocolError) return error
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof ProjectFileServiceError) {
    if (/not a directory|not a file|outside|must stay|invalid|looks unsafe/i.test(message)) {
      return new RemoteProtocolError('INVALID_PARAMS', message)
    }
    return new RemoteProtocolError('NOT_FOUND', message)
  }
  return new RemoteProtocolError('INTERNAL', message)
}

export async function listFiles(deps: RemoteRouterDeps, input: { projectId: string; dir?: string | null }) {
  const projectPath = requireProjectPath(deps, input.projectId)
  try {
    return await listRemoteDirectory({ projectId: input.projectId, projectPath, dir: input.dir ?? null })
  } catch (error) {
    throw toRemoteError(error)
  }
}

export async function readFile(deps: RemoteRouterDeps, input: { projectId: string; path: string; offset?: number; maxChars?: number }) {
  const projectPath = requireProjectPath(deps, input.projectId)
  try {
    return await readRemoteFileChunk({ projectId: input.projectId, projectPath, path: input.path, offset: input.offset, maxChars: input.maxChars })
  } catch (error) {
    throw toRemoteError(error)
  }
}

/** 二进制分块：与文本预览共用项目路径解析与错误映射，仅读取口径不同（字节 vs 字符）。 */
export async function readFileBytes(deps: RemoteRouterDeps, input: { projectId: string; path: string; offset?: number; maxBytes?: number }) {
  const projectPath = requireProjectPath(deps, input.projectId)
  try {
    return await readRemoteFileBytesChunk({ projectId: input.projectId, projectPath, path: input.path, offset: input.offset, maxBytes: input.maxBytes })
  } catch (error) {
    throw toRemoteError(error)
  }
}

export function subscribeFiles(deps: RemoteRouterDeps, connection: RemoteConnection, input: { projectId: string; dirs?: string[]; files?: string[] }) {
  try {
    return deps.files.subscribe(connection, input)
  } catch (error) {
    if (error instanceof Error && error.message === 'PROJECT_NOT_FOUND') throw new RemoteProtocolError('NOT_FOUND', 'Project not found.')
    throw error
  }
}

export function unsubscribeFiles(deps: RemoteRouterDeps, connection: RemoteConnection, input: { all?: boolean; projectId?: string; dirs?: string[]; files?: string[] }) {
  return deps.files.unsubscribe(connection, input)
}
