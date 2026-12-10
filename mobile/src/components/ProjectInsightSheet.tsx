import { useEffect, useState } from 'react'
import { useAppStore } from '../state/appStore'
import { RefreshIcon } from './icons'
import { Sheet } from './Sheet'

/**
 * 项目只读状态：Git 分支/变更 + 运行任务状态 + 单个任务的日志尾部。
 *
 * 全部只读——手机上看得到"电脑那边在跑什么、改了什么"，但启动/停止/提交一律留在电脑端
 * （见 docs/reference/remote-mobile-boundary.md：写盘类属第二类，不做）。
 */
export function ProjectInsightSheet({ open, projectId, onClose }: { open: boolean; projectId: string; onClose: () => void }) {
  const status = useAppStore((state) => state.status)
  const git = useAppStore((state) => state.gitByProject[projectId])
  const tasks = useAppStore((state) => state.tasksByProject[projectId])
  const taskOutputs = useAppStore((state) => state.taskOutputByKey)
  const actions = useAppStore((state) => state.actions)
  const [logTaskId, setLogTaskId] = useState<string | null>(null)

  useEffect(() => {
    if (!open || status.status !== 'ready') return
    void actions.loadGitStatus(projectId)
    void actions.loadTasksStatus(projectId)
  }, [actions, open, projectId, status.status])

  const refresh = () => {
    void actions.loadGitStatus(projectId)
    void actions.loadTasksStatus(projectId)
    if (logTaskId) void actions.loadTaskOutput(projectId, logTaskId)
  }

  const logKey = logTaskId ? `${projectId}\u0000${logTaskId}` : ''
  const log = logKey ? taskOutputs[logKey] : undefined

  if (logTaskId) {
    return (
      <Sheet
        open={open}
        title={`日志 · ${logTaskId}`}
        onClose={() => setLogTaskId(null)}
        header={
          <button type="button" className="btn btn-quiet btn-block" onClick={refresh}>
            <RefreshIcon size={14} /> 刷新日志
          </button>
        }
      >
        <div className="stack">
          {log ? (
            <>
              {log.truncated ? <div className="card-sub">只显示最后一段（更早的输出在电脑终端里）。</div> : null}
              <pre className="task-log">{log.content || '（这个任务还没有输出）'}</pre>
            </>
          ) : (
            <div className="empty" style={{ padding: '12px 4px' }}>
              {status.status === 'ready' ? '正在读取日志…' : '未连接电脑，读不到日志。'}
            </div>
          )}
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet
      open={open}
      title="项目状态"
      onClose={onClose}
      header={
        <button type="button" className="btn btn-quiet btn-block" onClick={refresh} disabled={status.status !== 'ready'}>
          <RefreshIcon size={14} /> 刷新
        </button>
      }
    >
      <div className="stack">
        {status.status !== 'ready' ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            未连接电脑，暂无状态。
          </div>
        ) : null}

        <div className="card pad-card">
          <div className="card-title">Git</div>
          {git ? (
            git.isRepository ? (
              <>
                <div className="host-main" style={{ textAlign: 'left', margin: '6px 0 8px' }}>
                  <b>
                    {git.branch || '（游离头）'}
                    {git.detached ? ' · detached' : ''}
                  </b>
                  <span>
                    {git.upstream ? `跟踪 ${git.upstream}` : '未设置上游'}
                    {git.ahead || git.behind ? ` · ↑${git.ahead} ↓${git.behind}` : ''}
                  </span>
                </div>
                <div className="stat-row">
                  <div>
                    <b>{git.changedFileCount}</b>
                    <span>变更文件</span>
                  </div>
                  <div>
                    <b>{git.hasConflicts ? '有' : '无'}</b>
                    <span>冲突</span>
                  </div>
                </div>
                {git.changedFiles.length > 0 ? (
                  <div className="git-file-list">
                    {git.changedFiles.slice(0, 40).map((file) => (
                      <div key={`${file.path}-${file.scope}`} className="git-file-row">
                        <span className={`git-scope git-scope-${file.scope}`}>{file.scope.slice(0, 1).toUpperCase()}</span>
                        <span className="git-file-path">{file.path}</span>
                      </div>
                    ))}
                    {git.changedFileCount > 40 || git.truncated ? <div className="card-sub">还有更多变更未展示。</div> : null}
                  </div>
                ) : (
                  <div className="card-sub">工作区是干净的。</div>
                )}
                <div className="tiny-note">只读视图，提交与分支操作在电脑端进行。</div>
              </>
            ) : (
              <div className="card-sub">{git.error || '这个目录不是 Git 仓库。'}</div>
            )
          ) : (
            <div className="card-sub">{status.status === 'ready' ? '正在读取 Git 状态…' : '未连接电脑。'}</div>
          )}
        </div>

        <div className="card pad-card">
          <div className="card-title">运行任务</div>
          {tasks && tasks.tasks.length > 0 ? (
            <div className="stack" style={{ marginTop: 8 }}>
              {tasks.tasks.map((task) => (
                <button
                  key={task.taskId}
                  type="button"
                  className="queue-row"
                  onClick={() => {
                    setLogTaskId(task.taskId)
                    void actions.loadTaskOutput(projectId, task.taskId)
                  }}
                >
                  <span className={`git-scope task-state task-state-${task.state}`}>{stateLabel(task.state)}</span>
                  <div className="queue-main">
                    <b>{task.name || task.taskId}</b>
                    <span>{task.urls?.length ? task.urls[0] : task.error || task.warning || task.taskId}</span>
                  </div>
                </button>
              ))}
              <div className="tiny-note">点一行看日志尾部；启动与停止仍在电脑端操作。</div>
            </div>
          ) : (
            <div className="card-sub">{status.status !== 'ready' ? '未连接电脑。' : tasks ? '这个项目没有配置运行任务。' : '正在读取运行任务…'}</div>
          )}
        </div>
      </div>
    </Sheet>
  )
}

const TASK_STATE_LABEL: Record<string, string> = {
  idle: '未运行',
  waiting: '等待',
  starting: '启动中',
  ready: '就绪',
  running: '运行中',
  stopping: '停止中',
  failed: '失败',
  stopped: '已停止',
}

function stateLabel(state: string): string {
  return TASK_STATE_LABEL[state] ?? state
}
