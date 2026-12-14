import type { AgentRuntimeAgentInfo } from 'workbench-agent-runtime'
import { type RemoteModel, useAppStore } from '../state/appStore'
import { CheckIcon, CpuIcon, MonitorIcon } from './icons'
import { Sheet } from './Sheet'

/** 新建会话时可选的 Agent：本机 + 可用的 ACP Agent；trash/transcript 只读来源不参与。 */
export function selectableRuntimeAgents(agents: AgentRuntimeAgentInfo[], models: RemoteModel[], modelsLoaded: boolean): AgentRuntimeAgentInfo[] {
  const nativeReady = !modelsLoaded || models.some((model) => model.enabled !== false)
  return agents.filter((agent) => {
    if (agent.agentId === 'native') return nativeReady
    return agent.protocol === 'acp'
  })
}

export function runtimeAgentLabelOf(agents: AgentRuntimeAgentInfo[], agentId: string): string {
  if (!agentId || agentId === 'native') return '本机 Agent'
  return agents.find((agent) => agent.agentId === agentId)?.label ?? agentId
}

/**
 * Agent 选择：和模型选择同一套 sheet / 行样式，只是选项来自电脑端探测结果。
 * 不可用的 Agent（未安装 / 不支持 ACP）置灰但保留，方便用户看到原因。
 */
export function AgentSheet({ open, selectedAgentId, onClose, onSelect }: { open: boolean; selectedAgentId: string; onClose: () => void; onSelect: (agentId: string) => void }) {
  const agents = useAppStore((state) => state.runtimeAgents)
  const loaded = useAppStore((state) => state.runtimeAgentsLoaded)
  const loading = useAppStore((state) => state.runtimeAgentsLoading)
  const models = useAppStore((state) => state.models)
  const modelsLoaded = useAppStore((state) => state.modelsLoaded)

  const choose = (agentId: string) => {
    onSelect(agentId)
    onClose()
  }

  const options = selectableRuntimeAgents(agents, models, modelsLoaded)

  return (
    <Sheet open={open} title="Agent" onClose={onClose}>
      <div className="stack">
        {options.map((agent) => {
          const selected = selectedAgentId === agent.agentId
          const disabled = !agent.available
          const detail = agent.agentId === 'native' ? (modelsLoaded ? `本机 · ${models.find((model) => model.enabled !== false)?.name ?? '未配置模型'}` : '本机 Agent') : agent.available ? `ACP${agent.version ? ` · v${agent.version}` : ''}` : (agent.errorCode ?? '暂不可用')
          return (
            <button key={agent.agentId} type="button" className={`model-row${selected ? ' sel' : ''}${disabled ? ' off' : ''}`} disabled={disabled} onClick={() => choose(agent.agentId)}>
              <span className="model-glyph" aria-hidden="true">
                {agent.agentId === 'native' ? <MonitorIcon size={15} /> : <CpuIcon size={15} />}
              </span>
              <div className="model-main">
                <b>
                  {agent.agentId === 'native' ? '本机 Agent' : agent.label}
                  {agent.agentId !== 'native' ? <span className="model-tag">ACP</span> : null}
                </b>
                <span>{detail}</span>
              </div>
              {selected ? (
                <span className="model-check">
                  <CheckIcon size={12} />
                </span>
              ) : null}
            </button>
          )
        })}
        {!loaded && loading ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            正在读取电脑上的 Agent…
          </div>
        ) : null}
        {!loaded && !loading ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            未连接电脑，暂时读不到 Agent 清单。
          </div>
        ) : null}
        {loaded && options.length === 0 ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            电脑上还没有可用的 Agent。
          </div>
        ) : null}
        <p className="tiny-note">ACP Agent 的进程与登录由电脑端管理，手机只负责选择目标。</p>
      </div>
    </Sheet>
  )
}
