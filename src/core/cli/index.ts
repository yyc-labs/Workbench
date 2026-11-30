import { ProjectRootError } from '../application/project/resolve-project-root'
import { loadSkillContext } from '../application/skill/install-skill'
import { SkillStateRejectedError } from '../application/skill/installer-state'
import { UseCaseError } from '../application/useCaseError'
import { EnvironmentError } from '../infrastructure/environment/environment'
import { CLI_ERROR_CODES, CLI_EXIT, type CliErrorCode } from '../shared/yworkbenchContract'
import { YWORKBENCH_HELP_TEXT } from '../shared/yworkbenchHelp'
import { runDoctor } from './commands/doctor'
import { runSceneDocs, runSceneInit, runSceneValidate } from './commands/scene'
import { runSkill } from './commands/skill'
import { runTranscript } from './commands/transcript'
import { resolveEnvironment, skillsRootCandidates } from './env'
import { CliContext, cliVersion } from './output'

/**
 * yworkbench 入口（docs/todo/22 §2/§7）：参数解析、命令路由、退出码、契约版本。
 * 只做装配：args → application 用例 → 输出，不承载业务规则。
 */

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

/** 摘出可出现在命令名之前的全局 flag，返回剩余参数。 */
function extractFlag(args: string[], name: string): [string | undefined, string[]] {
  let value: string | undefined
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) {
      value = args[i + 1]
      i++
      continue
    }
    rest.push(args[i])
  }
  return [value, rest]
}

async function main(argv: string[]): Promise<void> {
  const [envSpec, commandArgs] = extractFlag(argv, '--env')
  const [command, ...rest] = commandArgs
  const ctx = new CliContext(argv)

  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(YWORKBENCH_HELP_TEXT)
    process.exit(CLI_EXIT.ok)
  }
  if (command === '--version') {
    process.stdout.write(`${cliVersion()}\n`)
    process.exit(CLI_EXIT.ok)
  }

  const { environment, local } = await resolveEnvironment(envSpec ?? flagValue(rest, '--env'))

  switch (command) {
    case 'doctor':
      await runDoctor(ctx, environment, local, rest)
      break
    case 'skill':
      await runSkill(ctx, environment, local, rest)
      break
    case 'transcript':
      await runTranscript(ctx, environment, rest)
      break
    case 'scene': {
      const [sub, ...args] = rest
      if (sub === 'validate') {
        await runSceneValidate(ctx, environment, args, flagValue(args, '--project'))
      } else if (sub === 'init') {
        await runSceneInit(ctx, environment, args)
      } else if (sub === 'docs') {
        const context = await loadSkillContext(local, skillsRootCandidates(process.argv[1] ?? '.', process.cwd())).catch(() => null)
        await runSceneDocs(
          ctx,
          local,
          context?.skillsRoot ?? null,
          args.find((arg) => !arg.startsWith('--')),
        )
      } else {
        ctx.fail({ code: CLI_ERROR_CODES.unknownCommand, exitCode: CLI_EXIT.usage, message: `unknown scene subcommand: ${sub ?? '(none)'}`, hint: 'validate | init | docs' }, 'scene')
      }
      break
    }
    default:
      ctx.fail({ code: CLI_ERROR_CODES.unknownCommand, exitCode: CLI_EXIT.usage, message: `unknown command: ${command}`, hint: 'yworkbench --help' }, command)
  }
}

async function run(): Promise<void> {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    const ctx = new CliContext(process.argv.slice(2))
    if (error instanceof UseCaseError) {
      ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint, candidates: error.candidates })
    }
    if (error instanceof ProjectRootError) {
      ctx.fail({ code: error.code as CliErrorCode, exitCode: CLI_EXIT.usage, message: error.message, hint: error.hint })
    }
    if (error instanceof SkillStateRejectedError) {
      ctx.fail({ code: CLI_ERROR_CODES.stateRejected, exitCode: CLI_EXIT.business, message: error.message })
    }
    if (error instanceof EnvironmentError) {
      ctx.fail({ code: CLI_ERROR_CODES.environmentUnavailable, exitCode: CLI_EXIT.environment, message: error.message, hint: error.hint })
    }
    if (error && typeof error === 'object' && 'code' in error && (error as NodeJS.ErrnoException).code === 'EPIPE') {
      process.exit(CLI_EXIT.ok)
    }
    ctx.fail({ code: CLI_ERROR_CODES.internalError, exitCode: CLI_EXIT.environment, message: error instanceof Error ? (error.stack ?? error.message) : String(error) })
  }
  process.exit(CLI_EXIT.ok)
}

process.on('SIGINT', () => {
  process.exit(CLI_EXIT.interrupted)
})

void run()
