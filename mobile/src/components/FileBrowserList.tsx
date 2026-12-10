import { FileIcon } from 'workbench-agent-ui'
import { countGroupedEntries, type FileEntryGroups } from '../lib/fileTreeEntries'
import type { CachedFileEntry } from '../services/local-store/types'
import { ChevronDownIcon, ChevronRightIcon, FolderIcon } from './icons'

type FileBrowserListProps = {
  /** 已按「文件夹 / 文件 / 隐藏项」分好组的条目（页面算一次，别在渲染里重复分组）。 */
  groups: FileEntryGroups
  /** 过滤词：非空时空结果要给出「没有匹配」而不是「目录是空的」。 */
  query: string
  /** 隐藏项是否展开：搜索时页面会强制展开。 */
  hiddenOpen: boolean
  /** 搜索命中时隐藏项不再可折叠：这时收起等于把结果藏起来。 */
  hiddenLocked?: boolean
  onToggleHidden: () => void
  onOpen: (entry: CachedFileEntry) => void
}

/**
 * 项目树的一层目录（手机端）。
 *
 * 只负责渲染：分组标题 + 行；点击语义（进目录 / 开预览 / 命中排除规则）由文件页决定。
 * 三件事是为了手机首屏的可读性：
 * 1. 文件夹与文件分段，避免一列同构行靠图标去猜；
 * 2. 文件按扩展名取品牌色图标（与桌面、会话里的文件引用同一套 FileIcon）；
 * 3. 隐藏项默认折成一行，点开才展开。
 */
export function FileBrowserList({ groups, query, hiddenOpen, hiddenLocked = false, onToggleHidden, onOpen }: FileBrowserListProps) {
  const total = countGroupedEntries(groups)
  const filtering = query.trim().length > 0

  if (total === 0) {
    return <div className="card list file-empty tiny-note">{filtering ? `没有匹配「${query.trim()}」的条目。` : '这个目录是空的。'}</div>
  }

  return (
    <div className="file-groups">
      {groups.directories.length > 0 ? <FileEntrySection label="文件夹" entries={groups.directories} onOpen={onOpen} /> : null}
      {groups.files.length > 0 ? <FileEntrySection label="文件" entries={groups.files} onOpen={onOpen} /> : null}
      {groups.hidden.length > 0 ? (
        <div className="file-group">
          {/* 收起时这一行本身就是信息：有多少项被藏起来、藏了什么类型。 */}
          <div className="card list">
            {hiddenLocked ? (
              <div className="file-toggle file-toggle-static">
                <span className="file-toggle-caret">
                  <ChevronDownIcon size={15} />
                </span>
                <span className="file-toggle-label">命中隐藏项</span>
                <span className="chip chip-soft">{groups.hidden.length}</span>
                <span className="file-toggle-hint">搜索时自动展开</span>
              </div>
            ) : (
              <button type="button" className="file-toggle" aria-expanded={hiddenOpen} onClick={onToggleHidden}>
                <span className="file-toggle-caret">{hiddenOpen ? <ChevronDownIcon size={15} /> : <ChevronRightIcon size={15} />}</span>
                <span className="file-toggle-label">隐藏项</span>
                <span className="chip chip-soft">{groups.hidden.length}</span>
                <span className="file-toggle-hint">{hiddenOpen ? '收起' : '点号目录与构建产物'}</span>
              </button>
            )}
            {hiddenOpen ? groups.hidden.map((entry) => <FileEntryRow key={entry.relativePath} entry={entry} onOpen={onOpen} />) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function FileEntrySection({ label, entries, onOpen }: { label: string; entries: CachedFileEntry[]; onOpen: (entry: CachedFileEntry) => void }) {
  return (
    <div className="file-group">
      <div className="section-label">
        <span className="sec-dot" />
        {label}
        <span className="sheet-group-count">{entries.length}</span>
      </div>
      <div className="card list">
        {entries.map((entry) => (
          <FileEntryRow key={entry.relativePath} entry={entry} onOpen={onOpen} />
        ))}
      </div>
    </div>
  )
}

function FileEntryRow({ entry, onOpen }: { entry: CachedFileEntry; onOpen: (entry: CachedFileEntry) => void }) {
  const isDirectory = entry.kind === 'directory'
  return (
    <button type="button" className={`file-row${isDirectory ? ' file-row-dir' : ''}`} onClick={() => onOpen(entry)}>
      {isDirectory ? (
        <span className="file-dir-tile">
          <FolderIcon size={17} />
        </span>
      ) : (
        <span className="file-type-icon">
          <FileIcon path={entry.name} className="file-type-svg" />
        </span>
      )}
      <span className="file-name">{entry.name}</span>
      {entry.isExcluded ? <span className="chip chip-soft file-row-chip">已排除</span> : null}
      {isDirectory && !entry.isExcluded ? <ChevronRightIcon size={15} /> : null}
    </button>
  )
}
