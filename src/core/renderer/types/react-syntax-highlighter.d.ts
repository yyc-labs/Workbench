declare module 'react-syntax-highlighter' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react'

  export interface SyntaxHighlighterProps {
    language?: string
    style?: Record<string, CSSProperties>
    PreTag?: keyof JSX.IntrinsicElements | ComponentType<any>
    className?: string
    customStyle?: CSSProperties
    codeTagProps?: Record<string, unknown>
    children?: ReactNode
  }

  export const Prism: ComponentType<SyntaxHighlighterProps>
}

// 只取 Prism 子入口，避免根入口把未使用的 lowlight/hljs 全量语言包拉进 dev 模块图。
declare module 'react-syntax-highlighter/dist/esm/prism' {
  import type { ComponentType } from 'react'

  const SyntaxHighlighter: ComponentType<import('react-syntax-highlighter').SyntaxHighlighterProps>
  export default SyntaxHighlighter
}

declare module 'react-syntax-highlighter/dist/esm/styles/prism' {
  import type { CSSProperties } from 'react'

  export const oneDark: Record<string, CSSProperties>
  export const oneLight: Record<string, CSSProperties>
}
