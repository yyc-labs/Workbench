import { ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, HelpCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { ApprovalQuestion, ApprovalRequest } from '../../../shared/approval/types'
import { Input } from '../../components/ui/input'
import { clearAgentQuestionDraft, readAgentQuestionDraft, writeAgentQuestionDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'

type AgentQuestionPanelProps = {
  request: ApprovalRequest
  onDecision: (approved: boolean, remember?: boolean, answers?: string[][]) => void | Promise<void>
}

type DraftAnswer = { selected: string[]; draft: string }

function valuesOf(answer: DraftAnswer): string[] {
  const custom = answer.draft.trim()
  return custom ? [...answer.selected, custom] : answer.selected
}

/** 提问贴着输入卡出现：一次可以多题，来回切换逐题作答，全部答完才能提交。 */
export function AgentQuestionPanel({ request, onDecision }: AgentQuestionPanelProps) {
  const { t } = useI18n()
  const questions = request.questions ?? []
  const [stored] = useState(() => readAgentQuestionDraft(request.id, questions.length))
  const [index, setIndex] = useState(() => stored?.index ?? 0)
  const [answers, setAnswers] = useState<DraftAnswer[]>(() => stored?.answers ?? questions.map(() => ({ selected: [], draft: '' })))
  const [submitting, setSubmitting] = useState(false)
  // 提问卡可折叠：收起时只留标题与当前问题摘要，把纵向空间让给对话。
  const [collapsed, setCollapsed] = useState(false)

  // 作答进度按审批 id 落本地存储：界面重载后同一张问题卡接着选。
  useEffect(() => {
    writeAgentQuestionDraft(request.id, { index, answers })
  }, [request.id, index, answers])

  const current: ApprovalQuestion | undefined = questions[index]
  const answered = useMemo(() => questions.map((_, position) => valuesOf(answers[position] ?? { selected: [], draft: '' }).length > 0), [answers, questions])
  const allAnswered = answered.length > 0 && answered.every(Boolean)

  const updateCurrent = (patch: Partial<DraftAnswer>) => {
    setAnswers((previous) => previous.map((answer, position) => (position === index ? { ...answer, ...patch } : answer)))
  }

  const toggleOption = (option: string) => {
    if (!current) return
    const answer = answers[index] ?? { selected: [], draft: '' }
    if (current.multiple) {
      const selected = answer.selected.includes(option) ? answer.selected.filter((item) => item !== option) : [...answer.selected, option]
      updateCurrent({ selected })
      return
    }
    const selected = answer.selected[0] === option ? [] : [option]
    updateCurrent({ selected, draft: selected.length > 0 ? '' : answer.draft })
    // 单选即一次决定：选完自动进入下一题；最后一题只留选择，不自动提交。
    if (selected.length > 0 && index < questions.length - 1) setIndex(index + 1)
  }

  /** 回车等同「这题答完了」：有下一题就跳过去，最后一题不自动提交。 */
  const confirmCurrent = () => {
    if (!current) return
    const answer = answers[index] ?? { selected: [], draft: '' }
    if (valuesOf(answer).length > 0 && index < questions.length - 1) setIndex(index + 1)
  }

  const changeDraft = (value: string) => {
    if (!current) return
    const answer = answers[index] ?? { selected: [], draft: '' }
    updateCurrent({ draft: value, ...(current.multiple || !value.trim() ? {} : { selected: [] }) })
  }

  const submit = () => {
    if (submitting) return
    if (!allAnswered) {
      const firstMissing = answered.findIndex((value) => !value)
      if (firstMissing >= 0) setIndex(firstMissing)
      return
    }
    setSubmitting(true)
    const payload = questions.map((_, position) => valuesOf(answers[position] ?? { selected: [], draft: '' }))
    Promise.resolve(onDecision(true, false, payload)).finally(() => {
      clearAgentQuestionDraft(request.id)
      setSubmitting(false)
    })
  }

  return (
    <div className="mx-auto mb-2.5 w-full max-w-[840px] overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-[14px]">
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
          <span className="shrink-0 text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.approval.questionTitle')}</span>
          {request.context?.subagent ? (
            <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]" title={request.context.subagent.goal}>
              {t('localAgent.subagent.questionTag')}
            </span>
          ) : null}
          {questions.length > 1 ? <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.questionProgress', { current: String(index + 1), total: String(questions.length) })}</span> : null}
          <button
            type="button"
            className="ml-auto inline-flex h-7 shrink-0 items-center rounded-full border border-[color:var(--color-border)] px-3 text-[11px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50"
            onClick={() => {
              clearAgentQuestionDraft(request.id)
              onDecision(false)
            }}
            disabled={submitting}
          >
            {t('localAgent.approval.questionSkip')}
          </button>
          <button
            type="button"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={() => setCollapsed((value) => !value)}
            aria-expanded={!collapsed}
            aria-label={t(collapsed ? 'localAgent.showDetail' : 'localAgent.hideDetail')}
            title={t(collapsed ? 'localAgent.showDetail' : 'localAgent.hideDetail')}
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-300 ${collapsed ? '' : 'rotate-180'}`} strokeWidth={1.8} />
          </button>
        </div>

        {collapsed && current ? <p className="truncate text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{current.question}</p> : null}

        <div className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'}`}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-2.5">
              {questions.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1.5" role="tablist">
                  {questions.map((item, position) => {
                    const active = position === index
                    const done = answered[position]
                    return (
                      <button
                        key={`${position}-${item.question}`}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full border px-2 text-[10px] font-medium tabular-nums transition-colors ${
                          active
                            ? 'border-[color:var(--color-primary)]/50 bg-[color:var(--color-primary)]/10 text-[color:var(--color-foreground)]'
                            : done
                              ? 'border-[color:var(--color-border)] text-[color:var(--color-foreground)]'
                              : 'border-dashed border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'
                        }`}
                        onClick={() => setIndex(position)}
                        disabled={submitting}
                      >
                        {done && !active ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : position + 1}
                      </button>
                    )
                  })}
                </div>
              ) : null}

              {current ? (
                <>
                  <p className="text-[12px] leading-6 whitespace-pre-wrap text-[color:var(--color-foreground)]">
                    {current.question}
                    {current.multiple ? <span className="ml-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.questionMultipleHint')}</span> : null}
                  </p>
                  <div className="flex flex-col gap-1.5" role={current.multiple ? 'group' : 'radiogroup'}>
                    {current.options.map((option, position) => {
                      const active = (answers[index]?.selected ?? []).includes(option)
                      return (
                        <button
                          key={option}
                          type="button"
                          role={current.multiple ? 'checkbox' : 'radio'}
                          aria-checked={active}
                          className={`inline-flex min-h-8 w-full items-center gap-2 rounded-[10px] border px-3 py-1.5 text-left text-[11px] leading-5 transition-colors disabled:opacity-50 ${
                            active ? 'border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/10 text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
                          }`}
                          onClick={() => toggleOption(option)}
                          disabled={submitting}
                        >
                          <span className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${current.multiple ? 'rounded-[4px]' : 'rounded-full'} ${active ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)] text-white' : 'border-[color:var(--color-border)] text-transparent'}`}>
                            <Check className="h-2.5 w-2.5" strokeWidth={3} />
                          </span>
                          <span className="min-w-0">{option}</span>
                          {position === 0 ? <span className="ml-auto shrink-0 rounded-full bg-[color:var(--color-primary)]/10 px-1.5 py-0.5 text-[9px] font-medium text-[color:var(--color-primary)]">{t('localAgent.approval.questionRecommended')}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                </>
              ) : null}

              <div className="flex items-center gap-2">
                <Input
                  className="h-9"
                  textSize="xs"
                  value={answers[index]?.draft ?? ''}
                  onChange={(event) => changeDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      confirmCurrent()
                    }
                  }}
                  placeholder={t('localAgent.approval.customPlaceholder')}
                  autoFocus
                  disabled={submitting}
                />
                {questions.length > 1 ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                      onClick={() => setIndex((position) => Math.max(0, position - 1))}
                      disabled={index === 0 || submitting}
                      title={t('localAgent.approval.questionPrev')}
                      aria-label={t('localAgent.approval.questionPrev')}
                    >
                      <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                      onClick={() => setIndex((position) => Math.min(questions.length - 1, position + 1))}
                      disabled={index === questions.length - 1 || submitting}
                      title={t('localAgent.approval.questionNext')}
                      aria-label={t('localAgent.approval.questionNext')}
                    >
                      <ChevronRight className="h-4 w-4" strokeWidth={1.8} />
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover disabled:bg-[color:var(--color-accent)] disabled:text-[color:var(--color-muted-foreground)]"
                  onClick={submit}
                  disabled={submitting || !allAnswered}
                >
                  <ArrowUp className="h-3.5 w-3.5" strokeWidth={2} />
                  {t('localAgent.approval.questionSubmit')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
