/**
 * ACP prompt 内容块组装（纯函数，便于单测）。
 *
 * 只做「输入 → content blocks」的确定性转换，能力门控由调用方（AcpConnection）传入：
 * - 图片：Agent 声明不支持 image 输入时改写成文字说明，避免协议错误或静默丢图；
 * - 文件：ACP 没有原生附件块，统一拼成路径提示，让 Agent 用自己的文件工具读取。
 */
import type { AgentUiFileAttachment, AgentUiImageAttachment } from '../../../../../../../packages/agent-ui/src/types'
import type { AgentPromptInput } from '../../../../../shared/agentRuntime/types'

export interface AcpPromptBlockOptions {
  /** Agent 是否声明支持 image content block（promptCapabilities.image）。 */
  images: boolean
}

const DATA_URL_PATTERN = /^data:([^;]+);base64,(.*)$/s

function isDirectory(file: AgentUiFileAttachment): boolean {
  return file.kind === 'directory'
}

/** 文件 / 目录路径提示：与内置 Agent 的 buildUserFileContext 保持同一套约定。 */
export function buildAcpAttachedFilesContext(files: readonly AgentUiFileAttachment[] | undefined): string {
  if (!files?.length) return ''
  const folders = files.filter((file) => isDirectory(file))
  const regularFiles = files.filter((file) => !isDirectory(file))
  const sections: string[] = []
  if (regularFiles.length > 0) {
    const lines = regularFiles.map((file) => {
      if (file.relativePath) return `- ${file.relativePath}`
      return `- ${file.path} (outside the project)`
    })
    sections.push(['[Attached files]', 'The user attached these files to this message. Read them with your file reading tool when you need their contents.', ...lines].join('\n'))
  }
  if (folders.length > 0) {
    const lines = folders.map((folder) => `- ${folder.relativePath ?? folder.path}/`)
    sections.push(['[Attached folders]', 'The user attached these folders to this message. Browse them with your file listing tool, then read files inside when needed.', ...lines].join('\n'))
  }
  return sections.join('\n\n')
}

/** Agent 不支持图片输入时的兜底说明：至少让模型知道用户发过图、不要凭空猜测内容。 */
export function buildAcpSkippedImagesNote(attachments: readonly AgentUiImageAttachment[] | undefined): string {
  const names = (attachments ?? []).map((item) => item.name).filter(Boolean)
  if (names.length === 0) return ''
  return ['[Attached images]', `The user attached image(s) this agent cannot view: ${names.join(', ')}.`, 'Tell the user you cannot view the images instead of guessing their contents.'].join('\n')
}

function imageBlock(attachment: AgentUiImageAttachment): unknown | null {
  const match = DATA_URL_PATTERN.exec(attachment.dataUrl ?? '')
  if (!match) return null
  return { type: 'image', mimeType: match[1], data: match[2] }
}

export function buildAcpPromptBlocks(input: AgentPromptInput, options: AcpPromptBlockOptions): unknown[] {
  const blocks: unknown[] = []
  if (input.text) blocks.push({ type: 'text', text: input.text })
  const fileContext = buildAcpAttachedFilesContext(input.files)
  if (fileContext) blocks.push({ type: 'text', text: fileContext })
  if (options.images) {
    for (const attachment of input.attachments ?? []) {
      const block = imageBlock(attachment)
      if (block) blocks.push(block)
    }
  } else {
    const skipped = buildAcpSkippedImagesNote(input.attachments)
    if (skipped) blocks.push({ type: 'text', text: skipped })
  }
  for (const note of input.contextNotes ?? []) blocks.push({ type: 'text', text: `[${note.title}]\n${note.text}` })
  return blocks
}
