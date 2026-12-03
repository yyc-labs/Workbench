import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'

/** 会产出图片的工具：目前只有浏览器截图；read_image 只是读取已有图片，不算产出。 */
const IMAGE_OUTPUT_TOOL_NAMES = new Set(['browser_screenshot'])

export interface AgentImageOutput {
  /** 落盘绝对路径，同时作为稳定 id。 */
  path: string
  label: string
  mimeType?: string
  width?: number
  height?: number
  at: number
}

/** 汇总本次会话工具产出的图片（按时间倒序，路径去重）。 */
export function collectSessionImageOutputs(turns: LocalAgentRunDetail[]): AgentImageOutput[] {
  const seen = new Set<string>()
  const outputs: AgentImageOutput[] = []
  for (const turn of turns) {
    for (const message of turn.messages) {
      const tool = message.tool
      if (!tool || tool.status !== 'success' || !tool.imagePath) continue
      if (!IMAGE_OUTPUT_TOOL_NAMES.has(tool.name) || seen.has(tool.imagePath)) continue
      seen.add(tool.imagePath)
      outputs.push({
        path: tool.imagePath,
        label: tool.imageLabel || tool.summary || '',
        mimeType: tool.imageMimeType,
        width: tool.imageWidth,
        height: tool.imageHeight,
        at: message.at,
      })
    }
  }
  return outputs.sort((a, b) => b.at - a.at)
}
