import { Fragment, type ReactNode } from 'react'

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text))) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const token = match[0]
    if (token.startsWith('`')) nodes.push(<code key={`${keyPrefix}-c${index}`}>{token.slice(1, -1)}</code>)
    else nodes.push(<strong key={`${keyPrefix}-b${index}`}>{token.slice(2, -2)}</strong>)
    lastIndex = match.index + token.length
    index += 1
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

/** 移动端只需要最常见的 Markdown 子集：段落、围栏代码、行内代码与加粗。 */
export function Markdown({ text }: { text: string }) {
  const blocks = text.split(/```/)
  return (
    <div className="msg-ai">
      {blocks.map((block, blockIndex) => {
        if (blockIndex % 2 === 1) {
          const lines = block.replace(/^\n/, '').split('\n')
          const language = /^[\w+-]+$/.test(lines[0]?.trim() ?? '') ? lines.shift() : undefined
          return (
            <pre key={`code-${blockIndex}`}>
              {language ? <div style={{ opacity: 0.6, marginBottom: 6 }}>{language}</div> : null}
              <code>{lines.join('\n').replace(/\n$/, '')}</code>
            </pre>
          )
        }
        const paragraphs = block
          .split(/\n{2,}/)
          .map((part) => part.trim())
          .filter(Boolean)
        return (
          <Fragment key={`text-${blockIndex}`}>
            {paragraphs.map((paragraph, paragraphIndex) => (
              <p key={`p-${blockIndex}-${paragraphIndex}`}>{renderInline(paragraph, `${blockIndex}-${paragraphIndex}`)}</p>
            ))}
          </Fragment>
        )
      })}
    </div>
  )
}
