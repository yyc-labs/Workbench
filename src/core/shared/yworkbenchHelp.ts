/**
 * yworkbench --help 使用文档（docs/todo/22 §7）：CLI 输出与主进程 Ctrl+Shift+L 全局粘贴的单一来源。
 * 粘贴给任意 agent 的正文 = 双语功能引导（intro）+ 命令清单（help），防止两处文案漂移。
 * CLI 指令文本，不受 GUI i18n 规则约束。
 */

export type YworkbenchHelpLocale = 'en-US' | 'zh-CN'

export const YWORKBENCH_HELP_TEXT = `yworkbench — Workbench Agent Runtime CLI

Install: npm install -g yworkbench   (requires Node.js >= 22.5)

Usage:
  yworkbench --version | --help
  yworkbench doctor [--deep] [--json]
  yworkbench skill list|show <id>|status [<id>] [--agent A] [--scope user|project] [--env E] [--project P] [--json]
  yworkbench skill install <id> [--agent A] [--scope S] [--env E] [--project P] [--dry-run] [--json]
  yworkbench skill update [<id>] [--force] [...同上]
  yworkbench skill uninstall <id> [...同上]
  yworkbench skill diff <id> [...同上]
  yworkbench skill cleanup <id> [...同上]
  yworkbench scene validate <file…> [--json]
  yworkbench scene init <file.yscene> [--template minimal] [--json]
  yworkbench scene docs [protocol|manifest-schema|diagnostic-codes|examples]
  yworkbench transcript import --project <path> (--file <md> | --stdin) [--title T] [--source-label L] [--on-conflict error|new|replace] [--json]

Environments: auto | windows | wsl:<distro>
Exit codes: 0 ok · 1 business failure · 2 usage error · 3 environment error · 130 interrupted
`

const INTRO_ZH = `【yworkbench — Workbench 为 AI agent 提供的命令行工具】
Workbench 是一款本地桌面应用；通过 yworkbench 你可以直接调用它的能力，为用户管理技能、校验场景、归档会话。若命令不存在，请提示用户执行 npm install -g yworkbench（需要 Node.js >= 22.5）。

基础功能：
· skill —— 管理 Workbench 提供给各 agent（claude、codex 等）的技能包：安装 / 更新 / 卸载 / 查状态，支持用户级与项目级作用域。
· scene —— 校验与初始化 YScene 场景文件（Workbench 的资源编排格式），报告资源缺失与结构错误。
· transcript —— 把会话记录（markdown）导入 Workbench 转录库，按项目自动归档。
· doctor —— 自检 CLI 版本、skills 资源与运行环境是否就绪。

建议先运行 yworkbench doctor --json 确认环境，再按需使用以下命令：`

const INTRO_EN = `[yworkbench — the command-line tool Workbench exposes to AI agents]
Workbench is a local desktop app; through yworkbench you can call its capabilities directly to manage skills, validate scenes and archive sessions for the user. If the command is not found, ask the user to run: npm install -g yworkbench (Node.js >= 22.5).

Core capabilities:
· skill — manage skill packs Workbench provides to agents (claude, codex, ...): install / update / uninstall / status, at user or project scope.
· scene — validate and scaffold YScene files (Workbench's resource-orchestration format), reporting missing resources and structure errors.
· transcript — import session records (markdown) into the Workbench transcript library, archived per project.
· doctor — self-check the CLI version, bundled skills and runtime environment.

Run "yworkbench doctor --json" first to confirm the environment, then use the commands below as needed:`

/** 组装粘贴给 agent 的完整使用文档：功能引导 + 命令清单。 */
export function buildYworkbenchHelpDoc(locale: YworkbenchHelpLocale): string {
  const intro = locale === 'zh-CN' ? INTRO_ZH : INTRO_EN
  return `${intro}\n\n${YWORKBENCH_HELP_TEXT.trimEnd()}`
}
