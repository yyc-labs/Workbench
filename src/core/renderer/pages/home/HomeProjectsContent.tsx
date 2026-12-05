import { FolderOpen, Pin } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { ProjectCard } from '../../components/ProjectCard'
import { ScrollArea } from '../../components/ui/scroll-area'
import { WorkspaceClassifierPanel } from '../../components/WorkspaceClassifierPanel'
import { useI18n } from '../../i18n'
import type { HomeProjectsContentProps } from './home.types'
import { HomeWorkspaceGlyph } from './HomeWorkspaceGlyph'

function HomeProjectsContent({ folders, tags, configStartupDefaultFilter, classifierFilter, classifierCounts, setClassifierFilter, reorderFolders, reorderTags, setStartupDefaultFilter, pinnedProjects, recentProjects, groupedRecentProjects, onSelect, searchQuery }: HomeProjectsContentProps) {
  const { t } = useI18n()
  const contentRef = useRef<HTMLDivElement | null>(null)
  // 左栏（插画 + 筛选导航）吸附在未滚动时的原始纵坐标，即正文上内边距。
  const [leftStickyTop, setLeftStickyTop] = useState<number | null>(null)

  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content) return
    const measure = () => {
      setLeftStickyTop(Number.parseFloat(getComputedStyle(content).paddingTop) || 0)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
    }
  }, [])

  return (
    <div className="relative min-h-0 flex-1">
      {/* 滚动层铺满整个内容区：滚动条贴屏幕最右、贯穿整个容器高度。 */}
      <div className="absolute inset-0">
        <ScrollArea className="h-full">
          <div ref={contentRef} className="content-breathe home-content-flush">
            <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-9">
              {/* 左栏：插画、标题与筛选卡作为整体钉在原坐标；超出视口时栏内自滚，不随中间列表移动。 */}
              <div className="md:sticky md:z-10 md:w-[260px] md:min-w-[260px] md:shrink-0 md:self-start md:max-h-[calc(100vh-150px)] md:overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ top: leftStickyTop ?? undefined }}>
                <HomeWorkspaceGlyph />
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

              {/* 右栏：项目列表；顶部额外留白只作用于列表，左栏不受影响；窄窗口给右侧悬浮卡让位。 */}
              <div className="home-list-avoid-rail min-w-0 flex-1 md:mt-[60px]">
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
