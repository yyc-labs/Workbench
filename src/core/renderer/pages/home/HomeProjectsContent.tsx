import { FolderOpen, Pin } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { ProjectCard } from '../../components/ProjectCard'
import { ScrollArea } from '../../components/ui/scroll-area'
import { WorkspaceClassifierPanel } from '../../components/WorkspaceClassifierPanel'
import { useI18n } from '../../i18n'
import type { HomeProjectsContentProps } from './home.types'

function HomeProjectsContent({
  folders,
  tags,
  configStartupDefaultFilter,
  classifierFilter,
  classifierCounts,
  setClassifierFilter,
  reorderFolders,
  reorderTags,
  setStartupDefaultFilter,
  pinnedProjects,
  recentProjects,
  groupedRecentProjects,
  filteredProjectsCount,
  runningCount,
  onSelect,
  searchQuery,
}: HomeProjectsContentProps) {
  const { t } = useI18n()
  const contentRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLDivElement | null>(null)
  // 左栏（工作区/项目 + 筛选卡）吸附在未滚动时的原始纵坐标，即正文上内边距。
  const [leftStickyTop, setLeftStickyTop] = useState<number | null>(null)
  // 右栏用标题块等高占位对齐：计数回到标题行右下角，列表与上方的距离保持原样。
  const [titleHeight, setTitleHeight] = useState(0)

  useLayoutEffect(() => {
    const content = contentRef.current
    const title = titleRef.current
    if (!content) return
    const measure = () => {
      setLeftStickyTop(Number.parseFloat(getComputedStyle(content).paddingTop) || 0)
      if (title) setTitleHeight(title.offsetHeight)
    }
    measure()
    const observer = title ? new ResizeObserver(measure) : null
    observer?.observe(title as HTMLDivElement)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  return (
    <div className="relative min-h-0 flex-1">
      {/* 滚动层铺满整个内容区：滚动条贴屏幕最右、贯穿整个容器高度。 */}
      <div className="absolute inset-0">
        <ScrollArea className="h-full">
          <div ref={contentRef} className="content-breathe">
            <div className="flex flex-col gap-5 md:flex-row md:items-start">
              {/* 左栏：标题与筛选卡作为一个整体固定在原位，不随列表滚动。 */}
              <div className="md:sticky md:z-10 md:w-[260px] md:min-w-[260px] md:shrink-0 md:self-start" style={{ top: leftStickyTop ?? undefined }}>
                <div ref={titleRef} className="mb-6">
                  <p className="section-label mb-2">{t('common.workspace')}</p>
                  <h1 className="text-[28px] font-semibold tracking-[-0.035em] text-[color:var(--color-foreground)]">{t('common.projects')}</h1>
                </div>
                <WorkspaceClassifierPanel
                  folders={folders}
                  tags={tags}
                  activeFilter={classifierFilter}
                  counts={classifierCounts}
                  onChangeFilter={setClassifierFilter}
                  onReorderFolders={reorderFolders}
                  onReorderTags={reorderTags}
                  startupDefaultFilter={configStartupDefaultFilter}
                  onSetStartupDefaultFilter={setStartupDefaultFilter}
                />
              </div>

              {/* 右栏：项目计数、置顶与列表一起滚动；窄窗口给右侧悬浮卡动态让位。 */}
              <div className="home-list-avoid-rail min-w-0 flex-1">
                <div style={{ height: titleHeight || undefined }} className="mb-6 flex items-end justify-end">
                  <p className="mb-1 flex items-center gap-2 text-[13px] text-[color:var(--color-muted-foreground)]">
                    <span>{t('home.countProjects', { count: filteredProjectsCount })}</span>
                    {runningCount > 0 && (
                      <>
                        <span className="text-[color:var(--color-muted-foreground)]/70">&middot;</span>
                        <span className="flex items-center gap-1.5">
                          <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--color-success)]" />
                          {t('home.countRuntimesActive', { count: runningCount })}
                        </span>
                      </>
                    )}
                  </p>
                </div>

                {pinnedProjects.length === 0 && recentProjects.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2.5 py-24 text-center">
                    <FolderOpen className="h-5 w-5 text-[color:var(--color-muted-foreground)]/50" strokeWidth={1.6} />
                    <p className="text-sm text-[color:var(--color-muted-foreground)]">{searchQuery ? t('common.noProjectsMatch') : t('common.noProjectsYet')}</p>
                  </div>
                ) : (
                  <>
                    {pinnedProjects.length > 0 && (
                      <div className={recentProjects.length > 0 ? 'mb-7' : undefined}>
                        <div className="mb-2.5 flex items-center gap-2.5">
                          <Pin className="w-3.5 h-3.5 text-[color:var(--color-warning)]" strokeWidth={1.8} />
                          <h2 className="section-label">{t('common.pinned')}</h2>
                          <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{pinnedProjects.length}</span>
                        </div>
                        <div className="flex flex-col gap-2">
                          {pinnedProjects.map((project, index) => (
                            <ProjectCard key={project.id} project={project} folders={folders} tags={tags} index={index} onSelect={onSelect} />
                          ))}
                        </div>
                      </div>
                    )}

                    {recentProjects.length > 0 && (
                      <div>
                        <div className="mb-2.5 flex items-center gap-2.5">
                          <FolderOpen className="w-3.5 h-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                          <h2 className="section-label">{pinnedProjects.length > 0 ? t('common.projects') : t('common.projectGroups')}</h2>
                          <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{recentProjects.length}</span>
                        </div>
                        <div className={groupedRecentProjects.length > 1 ? 'space-y-5' : undefined}>
                          {groupedRecentProjects.map((group) => (
                            <section key={group.key}>
                              {groupedRecentProjects.length > 1 && (
                                <div className="mb-2 flex items-center gap-2">
                                  <h3 className="text-[12px] font-medium text-[color:var(--color-muted-foreground)]">{group.label}</h3>
                                  <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{group.projects.length}</span>
                                </div>
                              )}
                              <div className="flex flex-col gap-2">
                                {group.projects.map((project, index) => (
                                  <ProjectCard key={project.id} project={project} folders={folders} tags={tags} index={index} onSelect={onSelect} />
                                ))}
                              </div>
                            </section>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

export { HomeProjectsContent }
