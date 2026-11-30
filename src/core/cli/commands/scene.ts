import { validateSceneFile } from '../../application/scene/validate-scene-file'
import { SCENE_DOC_TOPICS, type SceneDocTopic, YSCENE_MINIMAL_TEMPLATE } from '../../domain/yscene/templates'
import { type EnvironmentAdapter, EnvironmentError } from '../../infrastructure/environment/environment'
import { CLI_ERROR_CODES, CLI_EXIT } from '../../shared/yworkbenchContract'
import { toEnvironmentPath } from '../env'
import { type CliContext, toCliDiagnostic, usageError } from '../output'

/** `yworkbench scene validate|init|docs`：只做装配 args → application 用例 → 输出（§2 归属速查）。 */

export async function runSceneValidate(ctx: CliContext, environment: EnvironmentAdapter, args: string[], projectRoot?: string): Promise<never> {
  // --project 的值不是待校验文件；带值 flag 需从位置参数里剔除。
  const files: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--project') {
      i++
      continue
    }
    if (!args[i].startsWith('--')) files.push(args[i])
  }
  if (files.length === 0) usageError(ctx, 'scene validate', 'at least one .yscene file is required', 'yworkbench scene validate <file…>')
  const results = []
  let exit: number = CLI_EXIT.ok
  for (const file of files) {
    const normalized = toEnvironmentPath(environment, file)
    try {
      const output = await validateSceneFile({ filePath: normalized, environment, projectRoot: projectRoot ? toEnvironmentPath(environment, projectRoot) : undefined })
      const diagnostics = output.diagnostics.map(toCliDiagnostic)
      const valid = !diagnostics.some((diagnostic) => diagnostic.severity === 'error')
      results.push({ file, valid, diagnostics })
      if (!valid) exit = CLI_EXIT.business
    } catch (error) {
      // 环境本身不可用（distro 不存在、wsl.exe 失败）不是「文件读不到」：交给顶层映射为退出码 3。
      if (error instanceof EnvironmentError) throw error
      const message = error instanceof Error ? error.message : String(error)
      ctx.warn(`warning: cannot read ${file}: ${message}`)
      results.push({ file, valid: false, diagnostics: [{ code: 'file.not-readable', severity: 'error' as const, message, hint: '检查路径是否存在、--env 是否指向文件所在的文件系统' }] })
      exit = CLI_EXIT.business
    }
  }
  const passed = results.filter((result) => result.valid).length
  ctx.result('scene validate', {
    valid: exit === CLI_EXIT.ok,
    results,
    summary: { total: results.length, passed, failed: results.length - passed },
  })
  if (!ctx.json) {
    for (const result of results) {
      ctx.human(`${result.valid ? 'PASS' : 'FAIL'}  ${result.file}`)
      for (const diagnostic of result.diagnostics) ctx.human(`  [${diagnostic.severity}] ${diagnostic.code}: ${diagnostic.message}`)
    }
    ctx.human(`${passed}/${results.length} passed`)
  }
  process.exit(exit)
}

export async function runSceneInit(ctx: CliContext, environment: EnvironmentAdapter, args: string[]): Promise<never> {
  const file = args.find((arg) => !arg.startsWith('--'))
  if (!file) usageError(ctx, 'scene init', 'target file is required', 'yworkbench scene init <file.yscene>')
  if (!file.endsWith('.yscene')) usageError(ctx, 'scene init', 'scene files must use the .yscene extension', `got: ${file}`)
  const templateFlagIndex = args.indexOf('--template')
  if (templateFlagIndex >= 0 && args[templateFlagIndex + 1] && args[templateFlagIndex + 1] !== 'minimal') {
    usageError(ctx, 'scene init', `unknown template: ${args[templateFlagIndex + 1]}`, 'v1 templates: minimal')
  }
  const normalized = toEnvironmentPath(environment, file)
  if (await environment.fs.exists(normalized)) {
    ctx.fail({ code: CLI_ERROR_CODES.conflictExists, exitCode: CLI_EXIT.business, message: `file already exists: ${file}`, hint: 'scene init 不覆盖已有文件' }, 'scene init')
  }
  const dir = normalized.slice(0, normalized.lastIndexOf('/'))
  if (dir) await environment.fs.mkdir(dir)
  await environment.fs.writeFile(normalized, YSCENE_MINIMAL_TEMPLATE)
  ctx.result('scene init', { data: { file, bytes: YSCENE_MINIMAL_TEMPLATE.length } })
  ctx.human(`created ${file}`)
  process.exit(CLI_EXIT.ok)
}

export async function runSceneDocs(ctx: CliContext, local: EnvironmentAdapter, skillsRoot: string | null, topic: string | undefined): Promise<never> {
  if (topic && !SCENE_DOC_TOPICS.includes(topic as SceneDocTopic)) {
    usageError(ctx, 'scene docs', `unknown topic: ${topic}`, `topics: ${SCENE_DOC_TOPICS.join(' | ')}`)
  }
  if (!skillsRoot) {
    ctx.fail({ code: CLI_ERROR_CODES.environmentUnavailable, exitCode: CLI_EXIT.environment, message: 'skills/ directory not found from this CLI location', hint: '设置 YWORKBENCH_SKILLS_ROOT 或从 Workbench 安装目录运行' }, 'scene docs')
  }
  const wanted = topic ? [topic] : SCENE_DOC_TOPICS
  const docs: Record<string, string> = {}
  for (const entry of wanted) {
    try {
      docs[entry] = await local.fs.readFile(`${skillsRoot}/yscene/references/${entry}.md`)
    } catch {
      ctx.fail({ code: CLI_ERROR_CODES.fileNotFound, exitCode: CLI_EXIT.environment, message: `reference doc missing: skills/yscene/references/${entry}.md` }, 'scene docs')
    }
  }
  ctx.result('scene docs', { data: docs })
  if (!ctx.json) for (const content of Object.values(docs)) ctx.human(content)
  process.exit(CLI_EXIT.ok)
}
