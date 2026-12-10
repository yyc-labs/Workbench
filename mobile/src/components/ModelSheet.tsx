import { useEffect } from 'react'
import { type RemoteModel, useAppStore } from '../state/appStore'
import { CheckIcon, MonitorIcon } from './icons'
import { Sheet } from './Sheet'

/**
 * 模型选择：手机只回传模型 id，真正的解析与回退都留在电脑端（`resolveModelId`）。
 * 默认态是「跟随电脑默认」，不选就等于用电脑上正在用的模型。
 */
export function resolveModelLabel(models: RemoteModel[], selectedModelId: string, activeModelId: string): string {
  if (selectedModelId) {
    const picked = models.find((model) => model.id === selectedModelId)
    return picked?.name ?? selectedModelId.slice(0, 12)
  }
  const active = models.find((model) => model.id === activeModelId)
  return active ? `${active.name}（电脑默认）` : '电脑默认模型'
}

export function ModelSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const models = useAppStore((state) => state.models)
  const modelsLoaded = useAppStore((state) => state.modelsLoaded)
  const activeModelId = useAppStore((state) => state.activeModelId)
  const selectedModelId = useAppStore((state) => state.selectedModelId)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  // 电脑上正在用的模型：只用于「跟随电脑默认」那行的副标题，不再拼一遍完整 label。
  const activeName = models.find((model) => model.id === activeModelId)?.name ?? ''

  // 打开时补一次（首次连接、电脑上刚加过模型都能立刻看到）。
  useEffect(() => {
    if (open && status.status === 'ready' && !modelsLoaded) void actions.loadModels()
  }, [actions, modelsLoaded, open, status.status])

  const choose = (modelId: string) => {
    actions.selectModel(modelId)
    onClose()
  }

  return (
    <Sheet open={open} title="模型" onClose={onClose}>
      <div className="stack">
        <button type="button" className={`model-row${selectedModelId === '' ? ' sel' : ''}`} onClick={() => choose('')}>
          <span className="model-glyph" aria-hidden="true">
            <MonitorIcon size={15} />
          </span>
          <div className="model-main">
            <b>跟随电脑默认</b>
            <span>{modelsLoaded ? (activeName ? `发送时用 ${activeName}` : '电脑上还没选定模型') : '连接电脑后可选具体模型'}</span>
          </div>
          {selectedModelId === '' ? (
            <span className="model-check">
              <CheckIcon size={12} />
            </span>
          ) : null}
        </button>

        {!modelsLoaded ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            {status.status === 'ready' ? '读不到模型清单，将按电脑默认模型发送。' : '未连接电脑，暂时读不到模型清单。'}
          </div>
        ) : models.length === 0 ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            电脑上还没有配置模型，去电脑端「设置 · 本地 Agent」添加。
          </div>
        ) : (
          models.map((model) => {
            const selected = selectedModelId === model.id
            const disabled = model.enabled === false
            return (
              <button key={model.id} type="button" className={`model-row${selected ? ' sel' : ''}${disabled ? ' off' : ''}`} disabled={disabled} onClick={() => choose(model.id)}>
                <span className="model-glyph" aria-hidden="true">
                  {(model.name.trim()[0] ?? '?').toUpperCase()}
                </span>
                <div className="model-main">
                  <b>
                    {model.name}
                    {model.id === activeModelId ? <span className="model-tag">默认</span> : null}
                  </b>
                  <span>{[model.model, model.contextWindow ? `${Math.round(model.contextWindow / 1000)}K 上下文` : null, model.supportsVision ? '可看图' : null].filter(Boolean).join(' · ') || model.id}</span>
                </div>
                {selected ? (
                  <span className="model-check">
                    <CheckIcon size={12} />
                  </span>
                ) : null}
              </button>
            )
          })
        )}

        <p className="tiny-note">模型在电脑上配置与维护，手机只负责这一次发送用哪一个。</p>
      </div>
    </Sheet>
  )
}
