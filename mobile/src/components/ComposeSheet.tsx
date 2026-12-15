import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type AgentSessionMeta, type AgentSessionRef, sessionRefKey } from 'workbench-agent-runtime'
import { pushBackOverlay } from '../lib/backOverlays'
import { type RuntimeChoice, runtimeChoiceKey, runtimeChoices, runtimeChoiceTitle, type SelectableChoice } from '../lib/runtimeOptions'
import { orderProjectsByLastRuntimeSession } from '../lib/runtimeSession'
import { type RemoteProject, useAppStore } from '../state/appStore'
import { AgentSheet, runtimeAgentLabelOf, selectableRuntimeAgents } from './AgentSheet'
import { CheckIcon, ChevronDownIcon, CpuIcon, LayersIcon, ShieldIcon } from './icons'
import { ModelSheet, resolveModelLabel } from './ModelSheet'
import { RuntimeOptionSheet } from './RuntimeOptionSheet'
import { Sheet } from './Sheet'

const SKELETON_CHIPS = 8
const LONG_PRESS_MS = 460
const LONG_PRESS_MOVE_TOLERANCE = 10

type PathHint = { project: RemoteProject; left: number; top: number; width: number; height: number }

type ComposeSheetProps = {
  open: boolean
  /** 项目已锁定时（项目弹窗里新建）不再显示项目选择器。 */
  fixedProjectId?: string | null
  onClose: () => void
  onCreated: (ref: AgentSessionRef) => void
}

function choiceIcon(choice: RuntimeChoice) {
  if (choice.kind === 'mode') return <ShieldIcon size={13} />
  if (choice.kind === 'model') return <CpuIcon size={13} />
  return <LayersIcon size={13} />
}

/** 新建会话表单：会话页与项目弹窗共用，保证两处行为一致（含项目长按看完整路径）。 */
export function ComposeSheet({ open, fixedProjectId, onClose, onCreated }: ComposeSheetProps) {
  const projects = useAppStore((state) => state.projects)
  const sessions = useAppStore((state) => state.runtimeSessions)
  const projectsLoaded = useAppStore((state) => state.projectsLoaded)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  const models = useAppStore((state) => state.models)
  const modelsLoaded = useAppStore((state) => state.modelsLoaded)
  const selectedModelId = useAppStore((state) => state.selectedModelId)
  const activeModelId = useAppStore((state) => state.activeModelId)
  const runtimeAgents = useAppStore((state) => state.runtimeAgents)
  const runtimeAgentsLoaded = useAppStore((state) => state.runtimeAgentsLoaded)
  const selectedRuntimeAgentId = useAppStore((state) => state.selectedRuntimeAgentId)
  const [composeProject, setComposeProject] = useState('')
  const [composeText, setComposeText] = useState('')
  const [sending, setSending] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const [choiceKey, setChoiceKey] = useState<string | null>(null)
  /** ACP 选型即备会话：默认值取电脑端会话声明（模式/模型/配置），发送时直接沿用。 */
  const [prepared, setPrepared] = useState<{ ref: AgentSessionRef; session: AgentSessionMeta } | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [prepareFailed, setPrepareFailed] = useState(false)
  const preparedRef = useRef<AgentSessionRef | null>(null)
  const preparedKeyRef = useRef<string | null>(null)
  const preparingKeyRef = useRef<string | null>(null)
  const handedOffRef = useRef(false)
  const prepareSeqRef = useRef(0)
  const mountedRef = useRef(false)
  const pickRef = useRef<HTMLDivElement | null>(null)
  const [pickFade, setPickFade] = useState({ top: false, bottom: false })
  const [pathHint, setPathHint] = useState<PathHint | null>(null)
  const pressTimerRef = useRef<number | null>(null)
  const pressStartRef = useRef<{ x: number; y: number } | null>(null)
  const hintOpenedAtRef = useRef(0)

  const ready = status.status === 'ready'
  const loadingProjects = ready && !projectsLoaded
  // 选择器按「项目最后一次会话」倒序：刚聊过的项目排在前面，没会话的置底并保持电脑端顺序。
  const orderedProjects = useMemo(() => orderProjectsByLastRuntimeSession(projects, sessions), [projects, sessions])
  const selectedProject = fixedProjectId || composeProject || orderedProjects[0]?.id || ''
  const fixedProject = fixedProjectId ? projects.find((project) => project.id === fixedProjectId) : undefined

  // 面板打开时若项目还没拉过（首次连接/上次拉取失败），补一次请求并展示骨架。
  useEffect(() => {
    if (open && ready && !projectsLoaded) void actions.refreshAll()
  }, [actions, open, projectsLoaded, ready])

  // Agent 清单按需拉：新增 ACP Agent、电脑上刚装好都能在一次打开后看到。
  useEffect(() => {
    if (open && ready && !runtimeAgentsLoaded) void actions.loadRuntimeAgents()
  }, [actions, open, ready, runtimeAgentsLoaded])

  const agentChoices = useMemo(() => selectableRuntimeAgents(runtimeAgents, models, modelsLoaded), [runtimeAgents, models, modelsLoaded])
  const usableAgents = agentChoices.filter((agent) => agent.available)
  // 记住的选择失效时回落：优先本机（保持旧行为），没有可用本机模型再落到第一个可用 ACP Agent。
  const composeAgentId = usableAgents.some((agent) => agent.agentId === selectedRuntimeAgentId) ? selectedRuntimeAgentId : usableAgents.some((agent) => agent.agentId === 'native') ? 'native' : (usableAgents[0]?.agentId ?? 'native')
  const agentReady = composeAgentId === 'native' ? !modelsLoaded || models.some((model) => model.enabled !== false) : usableAgents.some((agent) => agent.agentId === composeAgentId)

  // 预建会话的最新元信息：优先订阅流，其次会话目录，最后建会话时的返回值。
  const preparedSessionKey = prepared ? sessionRefKey(prepared.ref) : ''
  const streamMeta = useAppStore((state) => (preparedSessionKey ? state.runtimeStreams[preparedSessionKey]?.snapshot?.session : undefined))
  const storedMeta = useAppStore((state) => (preparedSessionKey ? state.runtimeSessions.find((item) => sessionRefKey(item.ref) === preparedSessionKey) : undefined))
  const preparedMeta = streamMeta ?? storedMeta ?? prepared?.session ?? null
  const { choices, readonlyModel } = useMemo(() => runtimeChoices(preparedMeta), [preparedMeta])
  const activeChoice = choices.find((choice): choice is SelectableChoice => choice.kind !== 'toggle' && runtimeChoiceKey(choice) === choiceKey) ?? null

  const discardPrepared = useCallback(() => {
    const ref = preparedRef.current
    const handedOff = handedOffRef.current
    preparedRef.current = null
    preparedKeyRef.current = null
    handedOffRef.current = false
    setPrepared(null)
    setChoiceKey(null)
    if (!ref || handedOff) return
    void actions.closeRuntimeSession(ref)
    void actions.archiveRuntimeSession(ref, true)
  }, [actions])

  // ACP 选型即备会话：与桌面同一套交互，模式/模型/配置在发送前就能改。
  useEffect(() => {
    if (!open) {
      discardPrepared()
      setPreparing(false)
      setPrepareFailed(false)
      return
    }
    if (!ready || !selectedProject || composeAgentId === 'native') {
      discardPrepared()
      setPreparing(false)
      setPrepareFailed(false)
      return
    }
    const key = `${selectedProject}:${composeAgentId}`
    if (preparedKeyRef.current === key) return
    // StrictMode 双挂载 / 依赖抖动时只留一路建会话请求。
    if (preparingKeyRef.current === key) return
    discardPrepared()
    const seq = prepareSeqRef.current + 1
    prepareSeqRef.current = seq
    preparingKeyRef.current = key
    setPreparing(true)
    setPrepareFailed(false)

    void actions
      .createRuntimeSession(selectedProject, { agentId: composeAgentId })
      .then((created) => {
        if (!created) {
          if (seq === prepareSeqRef.current && mountedRef.current) setPrepareFailed(true)
          return
        }
        if (seq !== prepareSeqRef.current || !mountedRef.current) {
          void actions.closeRuntimeSession(created.ref)
          void actions.archiveRuntimeSession(created.ref, true)
          return
        }
        preparedRef.current = created.ref
        preparedKeyRef.current = key
        setPrepared(created)
        handedOffRef.current = false
        void actions.openRuntimeSession(created.ref)
      })
      .finally(() => {
        if (preparingKeyRef.current === key) preparingKeyRef.current = null
        if (seq === prepareSeqRef.current && mountedRef.current) setPreparing(false)
      })
  }, [open, ready, selectedProject, composeAgentId, actions, discardPrepared])

  // 卸载时清掉只为选型建出来的空会话；已交给会话页的不能归档。
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const ref = preparedRef.current
      preparedRef.current = null
      preparedKeyRef.current = null
      if (!ref || handedOffRef.current) return
      void actions.closeRuntimeSession(ref)
      void actions.archiveRuntimeSession(ref, true)
    }
  }, [actions])

  // 项目超出可视高度时给上下渐隐，提示还能继续滑动。
  useEffect(() => {
    const element = pickRef.current
    if (!open || !element) {
      setPickFade({ top: false, bottom: false })
      return
    }
    const update = () => {
      const top = element.scrollTop > 4
      const bottom = element.scrollHeight - element.scrollTop - element.clientHeight > 4
      setPickFade((previous) => (previous.top === top && previous.bottom === bottom ? previous : { top, bottom }))
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    return () => element.removeEventListener('scroll', update)
  }, [open, orderedProjects, loadingProjects])

  useEffect(() => {
    if (!pathHint) return
    return pushBackOverlay(() => setPathHint(null))
  }, [pathHint])

  useEffect(() => {
    if (!open) setPathHint(null)
  }, [open])

  useEffect(() => () => clearPressTimer(), [])

  const clearPressTimer = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current)
      pressTimerRef.current = null
    }
  }

  const beginPress = (project: RemoteProject, event: ReactPointerEvent<HTMLButtonElement>) => {
    clearPressTimer()
    const element = event.currentTarget
    pressStartRef.current = { x: event.clientX, y: event.clientY }
    pressTimerRef.current = window.setTimeout(() => {
      const rect = element.getBoundingClientRect()
      setPathHint({ project, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
      hintOpenedAtRef.current = Date.now()
    }, LONG_PRESS_MS)
  }

  const movePress = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = pressStartRef.current
    if (!start) return
    if (Math.abs(event.clientX - start.x) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(event.clientY - start.y) > LONG_PRESS_MOVE_TOLERANCE) {
      clearPressTimer()
      pressStartRef.current = null
    }
  }

  const endPress = () => {
    clearPressTimer()
    pressStartRef.current = null
  }

  const selectProject = (project: RemoteProject) => {
    // 长按刚打开路径气泡时，松手产生的 click 不应顺带选中项目。
    if (Date.now() - hintOpenedAtRef.current < 400) return
    setComposeProject(project.id)
  }

  const applyChoice = async (choice: SelectableChoice, value: string) => {
    const ref = preparedRef.current
    if (!ref) return
    if (choice.kind === 'mode') await actions.setRuntimeMode(ref, value)
    else if (choice.kind === 'model') {
      if (choice.configId) await actions.setRuntimeConfigOption(ref, choice.configId, value)
      else await actions.setRuntimeModel(ref, value)
    } else await actions.setRuntimeConfigOption(ref, choice.id, value)
  }

  const toggleChoice = async (choice: Extract<RuntimeChoice, { kind: 'toggle' }>) => {
    const ref = preparedRef.current
    if (!ref) return
    await actions.setRuntimeConfigOption(ref, choice.id, !choice.current)
  }

  const submit = async () => {
    const projectId = selectedProject
    const prompt = composeText.trim()
    if (!projectId || !prompt || !agentReady || preparing) return
    setSending(true)
    try {
      actions.selectRuntimeAgent(composeAgentId)
      const preparedMatches = preparedRef.current && preparedKeyRef.current === `${projectId}:${composeAgentId}`
      let ref = preparedMatches ? preparedRef.current : null
      if (!ref) {
        // 统一会话：先建会话（目标 Agent 可带本机模型），再发送首条消息；两步都成功才关闭表单。
        const created = await actions.createRuntimeSession(projectId, {
          agentId: composeAgentId,
          ...(composeAgentId === 'native' && selectedModelId ? { modelId: selectedModelId } : {}),
        })
        if (!created) return
        ref = created.ref
      }
      const sent = await actions.sendRuntimePrompt(ref, prompt)
      if (sent) {
        handedOffRef.current = true
        setComposeText('')
        onCreated(ref)
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <Sheet open={open} title="新建会话" onClose={onClose}>
        <div className="stack">
          {fixedProjectId ? (
            <div className="compose-fixed">
              <span className="card-sub">项目</span>
              <span className="compose-fixed-name">{fixedProject?.name ?? fixedProjectId.slice(0, 8)}</span>
            </div>
          ) : (
            <div>
              <div className="row between" style={{ marginBottom: 8 }}>
                <span className="card-sub">{projectsLoaded && !loadingProjects ? `项目 · ${orderedProjects.length}` : '项目'}</span>
                {loadingProjects ? (
                  <span className="sync-hint">
                    <span className="spin spin-sm" />
                    正在从电脑读取
                  </span>
                ) : null}
              </div>
              {loadingProjects ? (
                <div className="project-pick" aria-busy="true" aria-label="正在读取项目">
                  {Array.from({ length: SKELETON_CHIPS }, (_, index) => (
                    <span key={index} className="skeleton-chip" />
                  ))}
                </div>
              ) : orderedProjects.length > 0 ? (
                <div ref={pickRef} className={`project-pick${pickFade.top ? ' fade-top' : ''}${pickFade.bottom ? ' fade-bottom' : ''}`}>
                  {orderedProjects.map((project) => {
                    const selected = selectedProject === project.id
                    return (
                      <button
                        key={project.id}
                        type="button"
                        className={`project-chip${selected ? ' selected' : ''}`}
                        onPointerDown={(event) => beginPress(project, event)}
                        onPointerMove={movePress}
                        onPointerUp={endPress}
                        onPointerLeave={endPress}
                        onPointerCancel={endPress}
                        onContextMenu={(event) => event.preventDefault()}
                        onClick={() => selectProject(project)}
                      >
                        <span className="project-chip-name">{project.name}</span>
                        {selected ? (
                          <span className="project-chip-check">
                            <CheckIcon size={13} />
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="empty" style={{ padding: '16px 12px' }}>
                  {ready ? '电脑上还没有项目。' : '未连接电脑，暂时读不到项目。'}
                </div>
              )}
            </div>
          )}
          <textarea className="field-input textarea" placeholder="描述要交给 Agent 的任务…" value={composeText} onChange={(event) => setComposeText(event.target.value)} />
          <button type="button" className="model-chip" onClick={() => setAgentOpen(true)}>
            <CpuIcon size={13} />
            <span className="model-chip-label">{runtimeAgentLabelOf(runtimeAgents, composeAgentId)}</span>
            <ChevronDownIcon size={12} />
          </button>
          {composeAgentId === 'native' && modelsLoaded ? (
            <button type="button" className="model-chip" onClick={() => setModelOpen(true)}>
              <CpuIcon size={13} />
              <span className="model-chip-label">{resolveModelLabel(models, selectedModelId, activeModelId)}</span>
              <ChevronDownIcon size={12} />
            </button>
          ) : null}
          {composeAgentId !== 'native' && preparing ? (
            <span className="sync-hint">
              <span className="spin spin-sm" />
              正在准备会话配置…
            </span>
          ) : null}
          {composeAgentId !== 'native' && prepareFailed ? <span className="sync-hint">读取会话配置失败，发送时会再建一次会话。</span> : null}
          {choices.length > 0 || readonlyModel ? (
            <div className="composer-options">
              {choices.map((choice) =>
                choice.kind === 'toggle' ? (
                  <button key={runtimeChoiceKey(choice)} type="button" className={`model-chip${choice.current ? ' is-on' : ''}`} aria-pressed={choice.current} onClick={() => void toggleChoice(choice)}>
                    {choiceIcon(choice)}
                    <span className="model-chip-label">{choice.label}</span>
                  </button>
                ) : (
                  <button key={runtimeChoiceKey(choice)} type="button" className="model-chip" onClick={() => setChoiceKey(runtimeChoiceKey(choice))}>
                    {choiceIcon(choice)}
                    <span className="model-chip-label">{choice.label}</span>
                    <ChevronDownIcon size={12} />
                  </button>
                ),
              )}
              {readonlyModel ? (
                <span className="model-chip is-readonly" aria-label={`当前模型 ${readonlyModel}`}>
                  <CpuIcon size={13} />
                  <span className="model-chip-label">{`模型 · ${readonlyModel}`}</span>
                </span>
              ) : null}
            </div>
          ) : null}
          <button type="button" className="btn btn-primary btn-block" disabled={sending || preparing || loadingProjects || !composeText.trim() || !selectedProject || !agentReady} onClick={() => void submit()}>
            {sending ? (
              <>
                <span className="spin spin-light" />
                正在创建
              </>
            ) : (
              '发送'
            )}
          </button>
        </div>
      </Sheet>

      <AgentSheet open={agentOpen} selectedAgentId={composeAgentId} onClose={() => setAgentOpen(false)} onSelect={(agentId) => actions.selectRuntimeAgent(agentId)} />
      <ModelSheet open={modelOpen} onClose={() => setModelOpen(false)} />
      <RuntimeOptionSheet
        open={Boolean(activeChoice)}
        title={activeChoice ? runtimeChoiceTitle(preparedMeta, activeChoice) : '选择'}
        note="修改会立即写回电脑端会话，发送时沿用同一份配置。"
        options={activeChoice ? activeChoice.options : []}
        value={activeChoice ? activeChoice.current : ''}
        onClose={() => setChoiceKey(null)}
        onSelect={(value) => {
          if (activeChoice) void applyChoice(activeChoice, value)
        }}
      />

      {pathHint
        ? createPortal(
            <div className="path-hint-layer" onPointerDown={() => setPathHint(null)} onContextMenu={(event) => event.preventDefault()}>
              <div className="path-hint-anchor" style={hintPlacement(pathHint)}>
                <div className="path-hint" role="tooltip">
                  <b>{pathHint.project.name}</b>
                  <span>{pathHint.project.path}</span>
                  <i>轻点任意处关闭</i>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

function hintPlacement(hint: PathHint) {
  const viewportWidth = window.innerWidth
  const width = Math.min(340, viewportWidth - 32)
  const left = Math.min(Math.max(12, hint.left), Math.max(12, viewportWidth - width - 12))
  const above = hint.top > 150
  return above ? { width, left, top: hint.top - 10, transform: 'translateY(-100%)' } : { width, left, top: hint.top + hint.height + 10 }
}
