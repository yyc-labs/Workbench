import { useAppStore } from '../stores/appStore'

/** 组件间隔为 0 时进入紧靠式布局（与代码页一致）：面板贴合、发丝线分界、折叠按钮让位给分隔线。 */
export function useComponentGapFlush(): boolean {
  return useAppStore((s) => (s.config.componentGapDistance ?? 12) === 0)
}
