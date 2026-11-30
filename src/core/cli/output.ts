import type { YSceneDiagnostic } from '../domain/yscene/types'
import { CLI_ERROR_CODES, CLI_EXIT, type CliDiagnostic, type CliEnvelope, type CliErrorCode, YWORKBENCH_DIAGNOSTIC_CONTRACT_VERSION, YWORKBENCH_SCHEMA_VERSION } from '../shared/yworkbenchContract'

/** 构建时由 esbuild --define 注入（package.json version）。 */
declare const __CLI_VERSION__: string

export function cliVersion(): string {
  return typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : '0.0.0-dev'
}

/**
 * 输出姿态（docs/todo/22 §7.3/§7.4）：--json 时 stdout 永远只有单一 JSON 对象
 * （错误也是），警告走 stderr；人类模式由命令自行打印。
 */
export class CliContext {
  readonly json: boolean
  readonly engineVersion: string

  constructor(argv: string[], engineVersion = 'Workbench') {
    this.json = argv.includes('--json')
    this.engineVersion = engineVersion
  }

  warn(message: string): void {
    process.stderr.write(`${message}\n`)
  }

  private emit(envelope: CliEnvelope): void {
    if (this.json) {
      process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`)
      return
    }
    process.stdout.write(`${JSON.stringify(envelope)}\n`)
  }

  base(command: string): Pick<CliEnvelope, 'command' | 'cliVersion' | 'schemaVersion' | 'diagnosticContractVersion' | 'engineVersion'> {
    return {
      command,
      cliVersion: cliVersion(),
      schemaVersion: YWORKBENCH_SCHEMA_VERSION,
      diagnosticContractVersion: YWORKBENCH_DIAGNOSTIC_CONTRACT_VERSION,
      engineVersion: this.engineVersion,
    }
  }

  /** 正常输出：payload 合并进信封；--json 之外的人类文本由调用方先自行打印。 */
  result(command: string, payload: Partial<CliEnvelope>): void {
    if (!this.json) return
    this.emit({ ok: true, ...this.base(command), ...payload })
  }

  fail(error: { code: CliErrorCode; exitCode: number; message: string; hint?: string; candidates?: string[] }, command = ''): never {
    if (this.json) {
      this.emit({ ok: false, ...this.base(command), error })
    } else {
      process.stderr.write(`error: ${error.message}\n`)
      if (error.hint) process.stderr.write(`hint: ${error.hint}\n`)
      if (error.candidates?.length) process.stderr.write(`candidates: ${error.candidates.join(', ')}\n`)
    }
    process.exit(error.exitCode)
  }

  human(line = ''): void {
    if (!this.json) process.stdout.write(`${line}\n`)
  }
}

export function usageError(ctx: CliContext, command: string, message: string, hint?: string): never {
  ctx.fail({ code: CLI_ERROR_CODES.usageError, exitCode: CLI_EXIT.usage, message, hint }, command)
}

export function toCliDiagnostic(diagnostic: YSceneDiagnostic): CliDiagnostic {
  return {
    code: diagnostic.code,
    severity: diagnostic.level === 'error' ? 'error' : 'warning',
    path: diagnostic.path ?? diagnostic.file,
    message: diagnostic.file && !diagnostic.path ? `${diagnostic.message} (${diagnostic.file})` : diagnostic.message,
  }
}
