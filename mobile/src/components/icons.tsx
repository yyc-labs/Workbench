import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function base({ size, children, ...props }: IconProps & { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width={size ?? 18} height={size ?? 18} className="i" style={{ width: size ?? 18, height: size ?? 18 }} {...props}>
      {children}
    </svg>
  )
}

export const ChatIcon = (props: IconProps) =>
  base({
    ...props,
    children: <path d="M20 11.6a7.2 7.2 0 0 1-7.2 7.2H8.4L4 22v-5.1a7.2 7.2 0 0 1 8.8-12.8A7.2 7.2 0 0 1 20 11.6Z" />,
  })

export const FolderIcon = (props: IconProps) =>
  base({
    ...props,
    children: <path d="M3.5 7.4a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.2a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />,
  })

export const ShieldIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M12 3l7 3v5.2c0 4.4-2.9 7.6-7 9-4.1-1.4-7-4.6-7-9V6Z" />
        <path d="m9 11.8 2.2 2.2L15.4 9.8" />
      </>
    ),
  })

export const UserIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <circle cx="12" cy="8.2" r="3.6" />
        <path d="M5.4 20a6.6 6.6 0 0 1 13.2 0" />
      </>
    ),
  })

export const PlusIcon = (props: IconProps) => base({ ...props, children: <path d="M12 5v14M5 12h14" /> })

export const ChevronRightIcon = (props: IconProps) => base({ ...props, children: <path d="m9.5 5.5 6.5 6.5-6.5 6.5" /> })

export const ChevronLeftIcon = (props: IconProps) => base({ ...props, children: <path d="M14.5 5.5 8 12l6.5 6.5" /> })

export const ChevronUpIcon = (props: IconProps) => base({ ...props, children: <path d="m6 14.5 6-6 6 6" /> })

export const ChevronDownIcon = (props: IconProps) => base({ ...props, children: <path d="m6 9.5 6 6 6-6" /> })

export const CpuIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="6" y="6" width="12" height="12" rx="2.6" />
        <rect x="9.8" y="9.8" width="4.4" height="4.4" rx="1.2" />
        <path d="M10 3.4v2.6M14 3.4v2.6M10 18v2.6M14 18v2.6M3.4 10H6M3.4 14H6M18 10h2.6M18 14h2.6" />
      </>
    ),
  })

export const ArrowLeftIcon = (props: IconProps) => base({ ...props, children: <path d="M14.5 6 8 12l6.5 6" /> })

export const MonitorIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="3" y="4.5" width="18" height="12" rx="2" />
        <path d="M9 20h6M12 16.5V20" />
      </>
    ),
  })

export const CameraIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M4 8.5V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v2" />
        <path d="M21 15.5V17a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1.5" />
        <circle cx="12" cy="12" r="3.4" />
      </>
    ),
  })

export const LockIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="5" y="10.5" width="14" height="9.5" rx="2.5" />
        <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      </>
    ),
  })

export const KeyIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M12 3l7 3v5.2c0 4.4-2.9 7.6-7 9-4.1-1.4-7-4.6-7-9V6Z" />
        <path d="M12 8.2v4.4M12 15.6h.01" />
      </>
    ),
  })

export const CopyIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15V6a2 2 0 0 1 2-2h9" />
      </>
    ),
  })

export const CloseIcon = (props: IconProps) => base({ ...props, children: <path d="M6 6l12 12M18 6 6 18" /> })

export const QrIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="3.4" y="3.4" width="6.4" height="6.4" rx="1.5" />
        <rect x="14.2" y="3.4" width="6.4" height="6.4" rx="1.5" />
        <rect x="3.4" y="14.2" width="6.4" height="6.4" rx="1.5" />
        <path d="M14.2 15.6h2.4M19.8 14.2v2.4M14.2 19.8h2.4M19.8 18.4v1.4" />
      </>
    ),
  })

export const CheckIcon = (props: IconProps) => base({ ...props, children: <path d="m5 12.5 4.5 4.5L19 7.5" /> })

export const StopIcon = (props: IconProps) => base({ ...props, children: <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none" /> })

export const SendIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M12 19V6" />
        <path d="m6.5 11.5 5.5-5.5 5.5 5.5" />
      </>
    ),
  })

export const WorkIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M9.5 18h5M10.5 21h3" />
        <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.2 1.1 2v.2h5v-.2c0-.8.5-1.5 1.1-2A6 6 0 0 0 12 3Z" />
      </>
    ),
  })

export const RefreshIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M20 11a8 8 0 1 0-2.3 5.7" />
        <path d="M20 4v7h-7" />
      </>
    ),
  })

export const SearchIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <circle cx="11" cy="11" r="6.4" />
        <path d="m15.8 15.8 4.2 4.2" />
      </>
    ),
  })
export const DatabaseIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <ellipse cx="12" cy="6" rx="7" ry="3" />
        <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
        <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
      </>
    ),
  })

export const TrashIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l1 13h9l1-13" />
        <path d="M10.5 11v5M13.5 11v5" />
      </>
    ),
  })

export const WifiIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M5 12.5a10 10 0 0 1 14 0" />
        <path d="M8 15.5a6 6 0 0 1 8 0" />
        <path d="M11 18.5a2 2 0 0 1 2 0" />
      </>
    ),
  })

export const TerminalIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
        <path d="m7.5 9 2.5 2.5L7.5 14M12.5 14h4" />
      </>
    ),
  })

export const HelpIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <circle cx="12" cy="12" r="8.6" />
        <path d="M9.7 9.5a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1.1 1-1.1 1.8M12 16.7h.01" />
      </>
    ),
  })

export const FileIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M6 3.5h8l4 4v13H6Z" />
        <path d="M14 3.5v4h4M9 12h6M9 15.5h6" />
      </>
    ),
  })

export const MoreIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <circle cx="6" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="18" cy="12" r="1.6" fill="currentColor" stroke="none" />
      </>
    ),
  })

export const PencilIcon = (props: IconProps) =>
  base({
    ...props,
    children: <path d="M4.5 19.5h4l9.4-9.4a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4.5 15.5Z" />,
  })

export const LayersIcon = (props: IconProps) =>
  base({
    ...props,
    children: <path d="m12 4 8 4-8 4-8-4 8-4Zm8 8-8 4-8-4m16 4.5-8 4-8-4" />,
  })

export const BellIcon = (props: IconProps) =>
  base({
    ...props,
    children: <path d="M12 4.5a5 5 0 0 0-5 5v3.2L5.5 16h13L17 12.7v-3.2a5 5 0 0 0-5-5Zm-2 13.2a2 2 0 0 0 4 0" />,
  })

/** 执行计划入口用：三条待办 + 两个对勾，跟桌面计划条的 ListTodo 同一个语义。 */
export const ListTodoIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M10 6.6h9.4M10 12h9.4M10 17.4h9.4" />
        <path d="m3.8 6.3 1.5 1.5L8 5.2" />
        <path d="m3.8 11.7 1.5 1.5L8 10.6" />
        <circle cx="5.4" cy="17.5" r="1.2" />
      </>
    ),
  })

/** Markdown 目录入口用：三个圆点 + 三条标题行。 */
export const ListIcon = (props: IconProps) =>
  base({
    ...props,
    children: (
      <>
        <path d="M4.6 6.5h.01M4.6 12h.01M4.6 17.5h.01" />
        <path d="M9 6.5h10.4M9 12h10.4M9 17.5h10.4" />
      </>
    ),
  })
