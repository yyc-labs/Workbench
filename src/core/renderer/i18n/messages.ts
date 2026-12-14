import { APP_DISPLAY_NAME } from '../../shared/appName'
import type { AppLocale } from '../../shared/types'
import { agentHistoryMessages } from './messages/agentHistory'
import { agentRuntimeMessages } from './messages/agentRuntime'
import { aiAndRuntimeMessages } from './messages/aiAndRuntime'
import { codeMessages } from './messages/code'
import { commonMessages } from './messages/common'
import { detailMessages } from './messages/detail'
import { docsAndCommandsMessages } from './messages/docsAndCommands'
import { filePreviewMessages } from './messages/filePreview'
import { learningMessages } from './messages/learning'
import { localAgentMessages } from './messages/localAgent'
import { markdownDocumentMessages } from './messages/markdownDocument'
import { projectMessages } from './messages/project'
import { quickActionsMessages } from './messages/quickActions'
import { remoteAccessMessages } from './messages/remoteAccess'
import { requirementMessages } from './messages/requirement'
import { settingsMessages } from './messages/settings'
import { terminalCollectionMessages } from './messages/terminalCollection'
import { transcriptMessages } from './messages/transcript'

export type ResolvedLocale = Exclude<AppLocale, 'system'>

export const SUPPORTED_LOCALES: readonly ResolvedLocale[] = ['en-US', 'zh-CN'] as const
export const FALLBACK_LOCALE: ResolvedLocale = 'en-US'

function mergeLocaleMessages(locale: ResolvedLocale) {
  return Object.assign(
    {},
    { common: commonMessages[locale].common },
    { settings: settingsMessages[locale].settings },
    { home: commonMessages[locale].home },
    { transcript: transcriptMessages[locale].transcript },
    { project: projectMessages[locale].project },
    { detail: detailMessages[locale].detail },
    { runTasks: detailMessages[locale].runTasks },
    { learning: learningMessages[locale].learning },
    { markdownDocument: markdownDocumentMessages[locale].markdownDocument },
    { filePreview: filePreviewMessages[locale].filePreview },
    {
      projectMeta: projectMessages[locale].projectMeta,
      workspaceManager: projectMessages[locale].workspaceManager,
    },
    { documentation: docsAndCommandsMessages[locale].documentation },
    {
      settingsTranscript: transcriptMessages[locale].settingsTranscript,
      settingsSnapshot: transcriptMessages[locale].settingsSnapshot,
      referenceDrawer: transcriptMessages[locale].referenceDrawer,
    },
    { runCommand: docsAndCommandsMessages[locale].runCommand },
    {
      settingsAiCommit: aiAndRuntimeMessages[locale].settingsAiCommit,
      startupLogs: aiAndRuntimeMessages[locale].startupLogs,
    },
    {
      codeWorkspace: codeMessages[locale].codeWorkspace,
      codeFileTree: codeMessages[locale].codeFileTree,
      codeMarkdown: codeMessages[locale].codeMarkdown,
    },
    {
      settingsRuntime: aiAndRuntimeMessages[locale].settingsRuntime,
      settingsProcesses: aiAndRuntimeMessages[locale].settingsProcesses,
      settingsRules: aiAndRuntimeMessages[locale].settingsRules,
    },
    { quickActions: quickActionsMessages[locale].quickActions },
    { requirement: requirementMessages[locale].requirement },
    { terminalCollection: terminalCollectionMessages[locale].terminalCollection },
    { agentHistory: agentHistoryMessages[locale].agentHistory },
    { localAgent: localAgentMessages[locale].localAgent },
    { agentRuntime: agentRuntimeMessages[locale].agentRuntime },
    { remoteAccess: remoteAccessMessages[locale].remoteAccess },
  )
}

export const messages = {
  'en-US': {
    appName: APP_DISPLAY_NAME,
    ...mergeLocaleMessages('en-US'),
  },
  'zh-CN': {
    appName: APP_DISPLAY_NAME,
    ...mergeLocaleMessages('zh-CN'),
  },
} as const

export type MessageTree = typeof messages
export type MessageKey = string
export type SettingsSectionMessageKey = string

export type InterpolationValues = Record<string, number | string>
