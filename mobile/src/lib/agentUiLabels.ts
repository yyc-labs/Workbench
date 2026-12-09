/** 共享对话组件的最小中文文案：桌面用完整 i18n，移动端只覆盖组件实际用到的键。 */

const TOOL_TITLES: Record<string, string> = {
  list_files: '列出文件',
  read_file: '读取文件',
  read_image: '查看图片',
  search_text: '搜索文本',
  write_file: '写入文件',
  edit_file: '修改文件',
  replace_in_file: '修改文件',
  patch_file: '修改文件',
  run_command: '执行命令',
  run_subagent: '子代理',
  update_plan: '更新计划',
  browser_navigate: '打开网页',
  browser_snapshot: '读取页面',
  browser_click: '点击页面',
  browser_type: '输入文字',
  browser_press_key: '按键',
  browser_select_option: '选择选项',
  browser_hover: '悬停',
  browser_scroll: '滚动页面',
  browser_wait_for: '等待页面',
  browser_screenshot: '网页截图',
  browser_tabs: '标签页',
  browser_close: '关闭页面',
}

const TOOL_STATUS: Record<string, string> = {
  running: '运行中',
  success: '完成',
  failed: '失败',
  rejected: '已拒绝',
  'waiting-approval': '等待审批',
  interrupted: '已中断',
}

const LABELS: Record<string, string> = {
  'common.copied': '已复制',
  'localAgent.fileOutsideProject': '项目外',
  'localAgent.messageActions.copy': '复制',
  'localAgent.messageActions.edit': '编辑',
  'localAgent.messageActions.expand': '展开',
  'localAgent.messageActions.collapse': '收起',
  'localAgent.messageMeta.durationLabel': '耗时 {duration}',
  'localAgent.messageMeta.turnTotalLabel': '整轮 {duration}',
  'localAgent.messageMeta.durationMilliseconds': '{ms}ms',
  'localAgent.messageMeta.durationSeconds': '{seconds}s',
  'localAgent.messageMeta.durationMinutes': '{minutes}分{seconds}秒',
  'localAgent.reasoning.active': '思考中',
  'localAgent.reasoning.chars': '{count} 字',
  'localAgent.stats.duration': '耗时',
  'localAgent.stats.model': '模型调用',
  'localAgent.stats.status': '状态',
  'localAgent.toolGroup.current': '正在{tools}',
  'localAgent.toolGroup.done': '完成 {count} 个工具',
  'localAgent.toolGroup.failed': '{count} 个失败',
  'localAgent.viewImage': '查看图片',
  'localAgent.viewShell': '查看 Shell',
  'localAgent.viewShellHint': '命令已运行 {seconds} 秒，可去电脑查看实时输出',
  'localAgent.workLog.active': '处理中',
  'localAgent.workLog.title': '工作过程',
  'localAgent.workLog.tools': '{count} 个工具',
  'localAgent.subagent.cardLabel': '子代理',
  'localAgent.subagent.currentTool': '正在使用 {tool}',
  'localAgent.subagent.liveWaiting': '等待轨迹…',
  'localAgent.subagent.traceGoal': '目标',
  'localAgent.subagent.traceReport': '结果',
  'localAgent.subagent.traceSteps': '{count} 步',
  'localAgent.running': '运行中',
  'localAgent.waitingApproval': '等待审批',
  'localAgent.success': '完成',
  'localAgent.failed': '失败',
  'localAgent.cancelled': '已取消',
  'localAgent.undone': '已撤销',
  'localAgent.stalled': '已停滞',
  'localAgent.queued': '排队中',
  'localAgent.retrying': '重连中',
}

export function agentUiTranslate(key: string, params?: Record<string, string | number>): string {
  if (key.startsWith('localAgent.tools.') && key.endsWith('.title')) {
    const name = key.slice('localAgent.tools.'.length, -'.title'.length)
    const text = TOOL_TITLES[name] ?? name
    return applyParams(text, params)
  }
  if (key.startsWith('localAgent.toolStatus.')) {
    const status = key.slice('localAgent.toolStatus.'.length)
    return TOOL_STATUS[status] ?? status
  }
  const template = LABELS[key]
  if (!template) return key.split('.').pop() ?? key
  return applyParams(template, params)
}

function applyParams(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}
