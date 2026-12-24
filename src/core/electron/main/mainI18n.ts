import type { AppLocale } from '../../shared/types'

export type MainLocale = Exclude<AppLocale, 'system'>

const FALLBACK_MAIN_LOCALE: MainLocale = 'en-US'

const mainMessages = {
  'en-US': {
    tray: {
      showMainWindow: 'Show Main Window',
      hideMainWindow: 'Hide Main Window',
      openHome: 'Open Home',
      openSettings: 'Open Settings',
      quitApp: 'Quit Workbench',
    },
    migration: {
      title: 'Workbench data migration complete',
      message: 'Your data from IDE Electron has been migrated to Workbench.',
      detail: 'The old data directory is still kept at:\n{path}\n\nWould you like to delete it now?',
      deleteOldData: 'Delete Old Data',
      keepOldData: 'Keep Old Data',
      failedTitle: 'Workbench data migration needs attention',
      failedMessage: 'Workbench could not read the old IDE Electron data.',
      failedDetail: 'Close any running IDE Electron window, then restart Workbench to retry.\n\nPath: {path}\n\nError: {error}',
      ok: 'OK',
    },
    feishu: {
      unknownProject: 'Unknown Project',
      waitingApproval: 'Waiting for Approval',
      waitingAnswer: 'Waiting for Your Answer',
      runFailed: 'Run Failed',
      sessionEnded: 'Session Ended',
      completed: 'Completed',
      builtinAgent: 'Built-in Agent',
      detailLabel: 'Detail',
      agentLabel: 'Agent',
      eventLabel: 'Event',
      timeLabel: 'Time',
      toolLabel: 'Tool',
      permissionModeLabel: 'Permission Mode',
      directoryLabel: 'Directory',
      sessionLabel: 'Session',
      turnLabel: 'Turn',
    },
    git: {
      noTextualPatchOutput: '(no textual patch output)',
      diffEmptyHint: 'Git status shows this file changed, but the diff is currently empty.',
      diffEmptyCause: 'This is usually caused by CRLF/LF normalization differences.',
      notARepository: 'Not a git repository.',
      file: 'File: {value}',
      status: 'Status: scope={scope}, index={index}, worktree={worktree}',
      eol: 'EOL: {value}',
      confirmCommand: 'You can run: git ls-files --eol -- "<file>" to confirm.',
    },
    learning: {
      defaults: {
        newNoteTitle: 'New Learning Note',
        introLine: 'What I learned today:',
      },
    },
    quickActions: {
      notification: {
        runTitle: 'Quick action executed',
        runBody: '\"{name}\" ran at {time}',
        failedTitle: 'Quick action failed',
        failedBody: '\"{name}\" failed: {error}',
      },
    },
    browserPageMenu: {
      copy: 'Copy',
      paste: 'Paste',
    },
    scaleCapsule: {
      zoom: 'Zoom',
    },
    approval: {
      notification: {
        title: 'Approval needed',
        body: 'The agent wants to run: {command}',
        questionTitle: 'The agent needs your decision',
        questionBody: 'Choose an answer so the run can continue: {command}',
        fileWriteTitle: 'File write needs approval',
        fileWriteBody: 'The agent wants to write: {command}',
        browserTabTitle: 'Browser tab access needs approval',
        browserTabBody: 'The agent wants to operate: {command}',
      },
    },
    hooks: {
      desktop: {
        completedTitle: 'Agent task completed',
        completedBody: '{project} finished the run.',
        failedTitle: 'Agent run failed',
        failedBody: '{project} failed: {error}',
        cancelledTitle: 'Agent run stopped',
        cancelledBody: '{project} was cancelled.',
      },
    },
    localAgent: {
      search: {
        limited: 'Showing first {shown} of {total} matches',
        summary: '{total} matches in {files} files',
        filesOnly: '{files} file(s) match',
        filesOnlyLimited: '{files} file(s) match (truncated)',
        fixedStringHint: 'the query was matched as literal text; pass regex=true when it contains regex metacharacters',
      },
      context: {
        compressed: 'Cleared the whole history and replaced it with a handoff brief ({count} messages dropped)',
        handoffPrompt: 'The conversation history was cleared and replaced by the handoff brief above. Continue from it: re-read what it does not state before assuming, and do not redo work it already records as done.',
      },
      subagent: {
        finished: 'Sub-agent finished in {steps} step(s)',
        failed: 'Sub-agent failed',
        timeout: 'The sub-agent ran out of its time budget and was stopped. Its partial answer was handed back to the main agent.',
      },
      image: {
        budgetExhausted: 'The image budget for this run is used up (the budget is shared with sub-agents, so delegating will not add more). Attach the remaining images to your next message, or raise "images per run" in the local agent settings.',
      },
      model: {
        fallback: 'The primary model failed. Switched to {model} for the rest of this run.',
      },
      stall: {
        nudgeStalled:
          'You have spent {steps} steps reading and searching — normal for a large project. If you already have enough information, wrap up with the conclusion or start the edit; if something is still missing, say what you are looking for and keep reading; if the request itself is unclear, ask the user with ask_user.',
        nudgeLast: 'Still nothing changed after {steps} steps. This is the last reminder for this run: either make the edit now, state the result or the blocker in one sentence, or ask the user with ask_user when the request is still unclear.',
        nudgeRepeat: 'You have called the same tool with the same arguments {times} times. That information is already in this conversation — decide from it and act instead of searching again.',
        stopped: 'Stopped after {step} steps: this run kept re-reading the project without making changes. Reply here with a narrower instruction to continue.',
        nudgePlan: 'Your published plan still has unfinished items: {items}. Continue with them or update the plan to match reality.',
        planOpenExit: 'The run finished but {count} plan item(s) are still open. Ask the agent to continue, or adjust the plan.',
        repeatHint: 'The agent repeated the same read/search call {times} times. This is only a notice — the run continues; interrupt it or add a more specific instruction if this is unintended.',
        stepBudget: 'You have used up the round budget of this sub-agent ({steps} rounds). Tools are now unavailable: write the final report with what you already found, and say what is still unverified.',
      },
      threadTitle: {
        reminder: 'You have not named this conversation yet. Call app_set_thread_title once with a short title for the user goal (noun phrase, same language as the user, at most 30 characters), then continue. Do not call it again later in this conversation.',
      },
      revert: {
        notice: '[App note] The user reverted file changes from earlier runs:\n{lines}\nThose edits are no longer in the working tree. Re-read the affected files before assuming their previous content.',
        undoLine: '- Undo of "{title}": restored {restored}; skipped {skipped} file(s).',
        checkpointLine: '- Git checkpoint restore for "{title}": restored {restored}; removed {removed} untracked file(s); skipped {skipped} file(s).',
        morePaths: '{paths} (+{count} more)',
        none: 'none',
      },
    },
    browserScreenshot: {
      triggerLabel: 'Screenshot',
      fixedPolicy: 'Floating elements',
      keepFixed: 'Keep page elements',
      hideFixed: 'Hide fixed and sticky elements',
      chooseContainer: 'Choose a scroll container',
      chooseElements: 'Mark elements, then press Enter to capture',
      markElement: 'Mark element',
      cancelMark: 'Cancel marking',
      cancelAction: 'Cancel',
      viewMarked: 'View marked elements',
      editMarked: 'Edit marked elements',
      lastAppearance: 'Show only in the last segment',
      firstAppearance: 'Show only in the first segment',
      alwaysHide: 'Hide in every segment',
      confirmElements: 'Press Enter to start capture',
      cancelSelection: 'Press Esc to cancel',
      markedSummary: 'Marked elements: {value}',
      fullPage: 'Full page',
      selectArea: 'Select area',
    },
  },
  'zh-CN': {
    tray: {
      showMainWindow: '显示主窗口',
      hideMainWindow: '隐藏主窗口',
      openHome: '打开首页',
      openSettings: '打开设置',
      quitApp: '退出 Workbench',
    },
    migration: {
      title: 'Workbench 数据迁移完成',
      message: 'IDE Electron 中的数据已经迁移到 Workbench。',
      detail: '旧数据目录仍保留在：\n{path}\n\n现在要删除旧数据目录吗？',
      deleteOldData: '删除旧数据',
      keepOldData: '保留旧数据',
      failedTitle: 'Workbench 数据迁移需要处理',
      failedMessage: 'Workbench 无法读取旧的 IDE Electron 数据。',
      failedDetail: '请关闭正在运行的 IDE Electron 窗口，然后重启 Workbench 重试。\n\n路径：{path}\n\n错误：{error}',
      ok: '确定',
    },
    feishu: {
      unknownProject: '未知项目',
      waitingApproval: '等待确认',
      waitingAnswer: '等待你的回答',
      runFailed: '运行失败',
      sessionEnded: '会话结束',
      completed: '已完成',
      builtinAgent: '内置 Agent',
      detailLabel: '内容',
      agentLabel: 'Agent',
      eventLabel: '事件',
      timeLabel: '时间',
      toolLabel: '工具',
      permissionModeLabel: '权限模式',
      directoryLabel: '目录',
      sessionLabel: '会话',
      turnLabel: '轮次',
    },
    git: {
      noTextualPatchOutput: '(无文本 patch 输出)',
      diffEmptyHint: 'Git 状态显示该文件存在变更，但当前 diff 为空。',
      diffEmptyCause: '这通常是 CRLF/LF 行尾规范化导致的显示差异。',
      notARepository: '不是 Git 仓库。',
      file: '文件: {value}',
      status: '状态: scope={scope}, index={index}, worktree={worktree}',
      eol: 'EOL: {value}',
      confirmCommand: '可执行: git ls-files --eol -- "<file>" 进一步确认。',
    },
    learning: {
      defaults: {
        newNoteTitle: '新学习记录',
        introLine: '今天学习到：',
      },
    },
    quickActions: {
      notification: {
        runTitle: '快捷操作已执行',
        runBody: '「{name}」已于 {time} 执行',
        failedTitle: '快捷操作执行失败',
        failedBody: '「{name}」执行失败：{error}',
      },
    },
    browserPageMenu: {
      copy: '复制',
      paste: '粘贴',
    },
    scaleCapsule: {
      zoom: '缩放',
    },
    approval: {
      notification: {
        title: '需要你的确认',
        body: 'Agent 想执行：{command}',
        questionTitle: 'Agent 需要你拿主意',
        questionBody: '选一个答案，这次运行才能继续：{command}',
        fileWriteTitle: '需要确认文件写入',
        fileWriteBody: 'Agent 想写入：{command}',
        browserTabTitle: '需要确认浏览器标签访问',
        browserTabBody: 'Agent 想操作：{command}',
      },
    },
    hooks: {
      desktop: {
        completedTitle: 'Agent 任务完成',
        completedBody: '{project} 已完成本轮运行。',
        failedTitle: 'Agent 运行失败',
        failedBody: '{project} 失败：{error}',
        cancelledTitle: 'Agent 运行已停止',
        cancelledBody: '{project} 已取消。',
      },
    },
    localAgent: {
      search: {
        limited: '显示前 {shown} 条，共 {total} 条',
        summary: '共 {total} 条，{files} 个文件',
        filesOnly: '{files} 个文件命中',
        filesOnlyLimited: '{files} 个文件命中（已截断）',
        fixedStringHint: '查询按字面文本匹配；含正则元字符时请传 regex=true',
      },
      context: {
        compressed: '已清空整段历史，改为交接摘要（丢弃 {count} 条消息）',
        handoffPrompt: '对话历史已被清空，并替换为上面的交接摘要。请以它为唯一背景继续：摘要没写到的先查证再决定，不要重做摘要里已记为完成的活。',
      },
      subagent: {
        finished: '子代理完成，共 {steps} 步',
        failed: '子代理失败',
        timeout: '子代理超出单次时限，已中止并把已有产出交回主 Agent。',
      },
      image: {
        budgetExhausted: '本轮图片额度已用尽（额度由主 Agent 与子代理共用，再委派子代理也不会多出额度）。请把剩余图片附在下一条消息里，或在本地 Agent 设置里调高「每轮 read_image 图片数」。',
      },
      model: {
        fallback: '主模型请求失败，本次运行改用 {model} 继续。',
      },
      stall: {
        nudgeStalled: '你已经连续 {steps} 步只在读和搜。大项目里这很正常：如果信息已经够了，就尽早给结论或动手改；还缺什么就说清在找什么、继续读也可以；要是读法本来就不清楚，就直接问用户（ask_user）。',
        nudgeLast: '已经连续 {steps} 步没有任何改动。这是本次运行的最后一次提醒：要么现在动手改，要么一句话说清结论或卡在哪里，要么还不清楚就直接问用户（ask_user）。',
        nudgeRepeat: '你已经用相同的参数调用同一个工具 {times} 次。这些信息这轮对话里已经有了，请据此决定并动手，不要再检索。',
        stopped: '已在第 {step} 步停止：这次运行一直在重复读取项目内容而没有改动。在本对话里回一句更具体的指示即可继续。',
        nudgePlan: '你发布的计划还有未完成项：{items}。请继续执行，或更新计划以反映实际变化。',
        planOpenExit: '运行已结束，但计划还有 {count} 项未完成。可以让它继续，或调整计划。',
        repeatHint: 'Agent 已连续 {times} 次用相同参数执行同一个读取/搜索操作。这里只做提示，不打断运行；如果不需要，可以停止或补充更具体的指示。',
        stepBudget: '本子代理的轮次上限（{steps} 轮）已用完，工具不再可用：请用已经查到的内容写最终报告，并说清还有哪些没能验证。',
      },
      threadTitle: {
        reminder: '你还没有给这个会话命名。请先用 app_set_thread_title 按用户目标起一个简短标题（名词短语、与用户同语言、不超过 30 字），然后继续；本会话之后不要再调用。',
      },
      revert: {
        notice: '[应用提示] 用户已撤销之前运行的文件改动：\n{lines}\n这些改动已经不在工作区里了。在假设文件仍是之前的内容之前，请重新读取相关文件。',
        undoLine: '- 撤销「{title}」：已恢复 {restored}；跳过 {skipped} 个文件。',
        checkpointLine: '- 恢复「{title}」的 Git 基线：已恢复 {restored}；删除 {removed} 个未跟踪文件；跳过 {skipped} 个文件。',
        morePaths: '{paths}（另有 {count} 个）',
        none: '无',
      },
    },
    browserScreenshot: {
      triggerLabel: '截图',
      fixedPolicy: '悬浮元素',
      keepFixed: '保留页面元素',
      hideFixed: '隐藏 fixed 和 sticky 元素',
      chooseContainer: '选择滚动容器',
      chooseElements: '标记元素，按 Enter 开始截图',
      markElement: '标记元素',
      cancelMark: '取消标记',
      cancelAction: '取消',
      viewMarked: '查看当前标记元素',
      editMarked: '编辑标记元素',
      lastAppearance: '仅在最后一段显示',
      firstAppearance: '仅在第一段显示',
      alwaysHide: '所有分段隐藏',
      confirmElements: '按 Enter 开始截图',
      cancelSelection: '按 Esc 取消',
      markedSummary: '已标记元素：{value} 个',
      fullPage: '整页截图',
      selectArea: '精准选择',
    },
  },
} as const

function readMainMessage(locale: MainLocale, key: string): string {
  const tree = mainMessages[locale] as Record<string, unknown>
  const segments = key.split('.')
  let current: unknown = tree

  for (const segment of segments) {
    if (!current || typeof current !== 'object' || !(segment in current)) {
      return key
    }
    current = (current as Record<string, unknown>)[segment]
  }

  return typeof current === 'string' ? current : key
}

function interpolateMainMessage(template: string, values?: Record<string, number | string>): string {
  if (!values) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name]
    return value === undefined ? `{${name}}` : String(value)
  })
}

export function resolveMainLocale(locale: AppLocale | undefined, systemLocale: string | undefined): MainLocale {
  if (locale === 'zh-CN' || locale === 'en-US') return locale
  const normalizedSystemLocale = (systemLocale || '').toLowerCase()
  if (normalizedSystemLocale.startsWith('zh')) return 'zh-CN'
  if (normalizedSystemLocale.startsWith('en')) return 'en-US'
  return FALLBACK_MAIN_LOCALE
}

export function translateMain(locale: MainLocale, key: string, values?: Record<string, number | string>): string {
  return interpolateMainMessage(readMainMessage(locale, key), values)
}

export function toFeishuLocaleTag(locale: MainLocale): 'en_us' | 'zh_cn' {
  return locale === 'zh-CN' ? 'zh_cn' : 'en_us'
}
