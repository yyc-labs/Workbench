/**
 * Playwright 的报错文本里常带终端高亮转义（`\u001b[2m…`），直接进工具结果会变成一堆乱码，
 * 模型和用户都得自己过滤。统一在这里清掉。
 */
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/g

export function cleanErrorMessage(value: string): string {
  return value
    .replace(ANSI_ESCAPE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
