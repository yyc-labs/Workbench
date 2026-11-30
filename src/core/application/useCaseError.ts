/** 应用层通用业务错误：cli 按 exitCode 映射退出码，--json 输出 error 信封。 */
export class UseCaseError extends Error {
  constructor(
    readonly code: string,
    readonly exitCode: number,
    message: string,
    readonly hint?: string,
    readonly candidates?: string[],
  ) {
    super(message)
    this.name = 'UseCaseError'
  }
}
