import { collectSceneResources, createSceneSourceResolver } from '../../domain/yscene/parser'
import type { YSceneManifest } from '../../domain/yscene/schema'
import type { YSceneDiagnostic } from '../../domain/yscene/types'
import { validateScene } from '../../domain/yscene/validate'
import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'

/**
 * 完整校验用例（docs/todo/22 §3）：GUI 与 CLI 共用。
 * 流程：读文件 → domain validateScene → collectSceneResources → 逐条存在性检查 → 汇总 diagnostics。
 * 资源存在性需要读真实文件系统，所以住 application，不属于纯 Domain。
 */

export type ValidateSceneFileInput = {
  /** 场景文件路径（绝对，或相对当前环境 cwd）。 */
  filePath: string
  environment: EnvironmentAdapter
  /**
   * 项目根：资源路径以此为基准。缺省时取场景文件所在目录，
   * 与 GUI 里「场景在独立目录根部」的常见布局一致。
   */
  projectRoot?: string
}

export type ValidateSceneFileOutput = {
  manifest: YSceneManifest | null
  diagnostics: YSceneDiagnostic[]
}

const EXISTENCE_CHECKED_KINDS = new Set(['module', 'inspector-document', 'scene-target', 'file-target'])

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

function dirnameOf(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, '')
  const cut = trimmed.lastIndexOf('/')
  if (cut < 0) return ''
  return cut === 0 ? '/' : trimmed.slice(0, cut)
}

function joinPosix(base: string, rel: string): string {
  if (!base) return rel.replace(/^\.\//, '')
  if (base === '/') return `/${rel.replace(/^\/+/, '')}`
  return `${base.replace(/\/+$/, '')}/${rel.replace(/^\/+/, '')}`
}

export async function validateSceneFile(input: ValidateSceneFileInput): Promise<ValidateSceneFileOutput> {
  const normalizedPath = toPosix(input.filePath)
  const projectRoot = input.projectRoot ? toPosix(input.projectRoot).replace(/\/+$/, '') : dirnameOf(normalizedPath)
  const sceneRelativePath = projectRoot && normalizedPath.startsWith(`${projectRoot}/`) ? normalizedPath.slice(projectRoot.length + 1) : (normalizedPath.split('/').pop() ?? normalizedPath)

  const readFile = async (relativePath: string): Promise<string> => input.environment.fs.readFile(joinPosix(projectRoot, relativePath))

  const source = await input.environment.fs.readFile(normalizedPath)
  const domain = await validateScene({ source, sceneRelativePath, readFile })

  const resources = collectSceneResources(domain.graph, sceneRelativePath, {
    includedFiles: domain.expanded.dependencies,
    sources: createSceneSourceResolver(domain.expanded.origins, sceneRelativePath),
  })

  const diagnostics: YSceneDiagnostic[] = [...domain.diagnostics]
  const checked = new Set<string>()
  for (const resource of resources) {
    if (!EXISTENCE_CHECKED_KINDS.has(resource.kind)) continue
    const key = `${resource.kind}:${resource.path}`
    if (checked.has(key)) continue
    checked.add(key)
    const exists = await input.environment.fs.exists(joinPosix(projectRoot, resource.path))
    if (!exists) {
      diagnostics.push({
        level: 'error',
        code: 'resource.not-found',
        message: `Resource file does not exist: ${resource.path}`,
        path: resource.declaredBy[0] ?? sceneRelativePath,
        file: resource.path,
      })
    }
  }

  return { manifest: domain.manifest, diagnostics }
}
