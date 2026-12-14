import { SquareX } from 'lucide-react'
import { useState } from 'react'
import type { AgentRuntimeElicitationResponse } from '../../../../shared/agentRuntime/runtimeApi'
import type { AgentElicitationRequest, AgentThreadSnapshot } from '../../../../shared/agentRuntime/types'

type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * 会话级动作卡：Elicitation 表单。
 * 权限请求由统一审批通道（ApprovalCard）展示，这里不再重复画提示卡。
 * 排队项不在这里画卡：统一交给输入框上方的 AgentQueueRail（与 native 排队共用一份组件）。
 */
export function AgentRuntimeActionCards({ snapshot, t, onRespondElicitation }: { snapshot: AgentThreadSnapshot; t: Translate; onRespondElicitation: (input: AgentRuntimeElicitationResponse) => void }) {
  return (
    <>
      {(snapshot.pendingElicitations ?? []).map((request) => (
        <ElicitationCard key={request.requestId} request={request} t={t} onRespond={onRespondElicitation} />
      ))}
    </>
  )
}

function ElicitationCard({ request, t, onRespond }: { request: AgentElicitationRequest; t: Translate; onRespond: (input: AgentRuntimeElicitationResponse) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const submit = (action: AgentRuntimeElicitationResponse['action']) => {
    setSubmitting(true)
    onRespond({ requestId: request.requestId, action, answers })
  }
  return (
    <div className="surface-card flex flex-col gap-2 p-3">
      <div className="text-xs font-medium text-[color:var(--color-foreground)]">{request.message || t('agentRuntime.elicitation.title')}</div>
      {request.mode === 'url' ? (
        <div className="text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
          {t('agentRuntime.elicitation.urlHint')}
          {request.url ? <div className="mt-1 break-all font-mono text-[10px]">{request.url}</div> : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {request.fields.map((field) => (
            <label key={field.name} className="flex flex-col gap-1 text-[11px] text-[color:var(--color-muted-foreground)]">
              <span>
                {field.label ?? field.name}
                {field.required ? <span className="ml-1 text-[color:var(--color-warning)]">{t('agentRuntime.elicitation.required')}</span> : null}
              </span>
              {field.type === 'enum' ? (
                <select className="quiet-control h-8 rounded-lg px-2 text-xs text-[color:var(--color-foreground)]" value={answers[field.name] ?? ''} onChange={(event) => setAnswers((current) => ({ ...current, [field.name]: event.target.value }))}>
                  <option value="" />
                  {(field.options ?? []).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label ?? option.value}
                    </option>
                  ))}
                </select>
              ) : field.type === 'boolean' ? (
                <input type="checkbox" checked={answers[field.name] === 'true'} onChange={(event) => setAnswers((current) => ({ ...current, [field.name]: event.target.checked ? 'true' : 'false' }))} />
              ) : (
                <input className="quiet-control h-8 rounded-lg px-2 text-xs text-[color:var(--color-foreground)]" type={field.type === 'number' ? 'number' : 'text'} value={answers[field.name] ?? ''} onChange={(event) => setAnswers((current) => ({ ...current, [field.name]: event.target.value }))} />
              )}
            </label>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button type="button" className="button-interactive rounded-full bg-[color:var(--color-primary)] px-3 py-1 text-[11px] font-medium text-[color:var(--color-primary-foreground)] disabled:opacity-50" disabled={submitting} onClick={() => submit('accept')}>
          {request.mode === 'url' ? t('agentRuntime.elicitation.openUrl') : t('agentRuntime.elicitation.accept')}
        </button>
        <button type="button" className="button-interactive rounded-full px-3 py-1 text-[11px] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" disabled={submitting} onClick={() => submit('decline')}>
          {t('agentRuntime.elicitation.decline')}
        </button>
        <button type="button" className="button-interactive ml-auto rounded-full p-1 text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]" disabled={submitting} onClick={() => submit('cancel')}>
          <SquareX className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
