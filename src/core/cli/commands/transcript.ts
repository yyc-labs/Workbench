import { ProjectRootError, resolveProjectRoot } from '../../application/project/resolve-project-root'
import { importTranscript, type TranscriptConflictPolicy } from '../../application/transcript/import-transcript'
import { UseCaseError } from '../../application/useCaseError'
import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { CLI_ERROR_CODES, CLI_EXIT, type CliErrorCode } from '../../shared/yworkbenchContract'
import { toEnvironmentPath } from '../env'
import { type CliContext, usageError } from '../output'

/** `yworkbench transcript import`：CLI 不依赖 userData 项目注册表，--project 路径即权威（§9.1）。 */

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      data += chunk
    })
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', reject)
  })
}

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

export async function runTranscript(ctx: CliContext, environment: EnvironmentAdapter, args: string[]): Promise<never> {
  if (args[0] !== 'import') usageError(ctx, 'transcript', `unknown transcript subcommand: ${args[0] ?? '(none)'}`, 'yworkbench transcript import --project <path> (--file <md> | --stdin)')
  const argv = args.slice(1)
  const project = flagValue(argv, '--project')
  const file = flagValue(argv, '--file')
  const useStdin = argv.includes('--stdin')
  if (!file && !useStdin) usageError(ctx, 'transcript import', 'provide --file <md> or --stdin', 'markdown 内容来源二选一')
  if (file && useStdin) usageError(ctx, 'transcript import', '--file and --stdin cannot be combined')
  const rawPolicy = flagValue(argv, '--on-conflict') ?? 'error'
  if (!['error', 'new', 'replace'].includes(rawPolicy)) usageError(ctx, 'transcript import', `invalid --on-conflict: ${rawPolicy}`, 'error | new | replace')
  const onConflict = rawPolicy as TranscriptConflictPolicy

  let body: string
  let defaultTitle: string
  if (file) {
    const normalized = toEnvironmentPath(environment, file)
    try {
      body = await environment.fs.readFile(normalized)
    } catch (error) {
      ctx.fail({ code: CLI_ERROR_CODES.fileNotFound, exitCode: CLI_EXIT.business, message: `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}` }, 'transcript import')
    }
    defaultTitle = (
      file
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop() ?? 'transcript'
    ).replace(/\.md$/i, '')
  } else {
    body = await readStdin()
    defaultTitle = 'transcript'
  }
  if (!body.trim()) {
    ctx.fail({ code: CLI_ERROR_CODES.usageError, exitCode: CLI_EXIT.usage, message: 'transcript body is empty' }, 'transcript import')
  }

  try {
    const projectRoot = await resolveProjectRoot({ environment, explicitPath: project })
    const result = await importTranscript({
      environment,
      projectRoot,
      title: flagValue(argv, '--title') ?? defaultTitle,
      sourceLabel: flagValue(argv, '--source-label'),
      body,
      onConflict,
    })
    ctx.result('transcript import', { data: { filePath: result.filePath, slug: result.slug, sessionId: result.sessionId, replacedBackup: result.replacedBackup } })
    ctx.human(`imported → ${result.filePath}`)
    process.exit(CLI_EXIT.ok)
  } catch (error) {
    if (error instanceof ProjectRootError) {
      ctx.fail({ code: error.code as CliErrorCode, exitCode: CLI_EXIT.usage, message: error.message, hint: error.hint }, 'transcript import')
    }
    if (error instanceof UseCaseError) {
      ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint }, 'transcript import')
    }
    throw error
  }
}
