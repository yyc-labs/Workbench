import { ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, HelpCircle, Plus } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { ApprovalQuestion, ApprovalRequest } from '../../../shared/approval/types'
import { Input } from '../../components/ui/input'
import { Textarea } from '../../components/ui/textarea'
import { clearAgentQuestionDraft, readAgentQuestionDraft, writeAgentQuestionDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'

type AgentQuestionPanelProps = {
  request: ApprovalRequest
  /** supplement：不属于任何一题的补充说明，由 Agent 在工具结果里单独看到。 */
  onDecision: (approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => void | Promise<void>
}

type DraftAnswer = { selected: string[]; draft: string }

function valuesOf(answer: DraftAnswer): string[] {
  const custom = answer.draft.trim()
  return custom ? [...answer.selected, custom] : answer.selected
}

/**
 * 方向键先让给光标：焦点在自定义回复框或补充输入框时，只有光标贴在这一行两端（或框里本来就空）才用 ← / → 切题，
 * 正在改字的人不会被方向键带走。
 */
function canSwitchQuestionByCaret(target: EventTarget | null, key: 'ArrowLeft' | 'ArrowRight'): boolean {
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return true
  const { selectionStart, selectionEnd, value } = target
  if (selectionStart === null || selectionStart !== selectionEnd) return false
  return key === 'ArrowLeft' ? selectionStart === 0 : selectionStart === value.length
}

/** 提问贴着输入卡出现：一次可以多题，来回切换逐题作答，全部答完才能提交；不想选的题选「让 Agent 自己决定」即可。 */
export function AgentQuestionPanel({ request, onDecision }: AgentQuestionPanelProps) {
  const { t } = useI18n()
  const questions = request.questions ?? []
  const [stored] = useState(() => readAgentQuestionDraft(request.id, questions.length))
  const [index, setIndex] = useState(() => stored?.index ?? 0)
  const [answers, setAnswers] = useState<DraftAnswer[]>(() => stored?.answers ?? questions.map(() => ({ selected: [], draft: '' })))
  // 补充步骤里单独写下的一句话：不属于任何一题，提交时作为「用户补充」单独交给 Agent。
  const [supplement, setSupplement] = useState(() => stored?.supplement ?? '')
  const [submitting, setSubmitting] = useState(false)
  // 提问卡可折叠：收起时只留标题与当前问题摘要，把纵向空间让给对话。
  const [collapsed, setCollapsed] = useState(false)
  // 键盘切题：切完把焦点交给当前这题的作答框，方向键与打字都不用再点一下鼠标。
  const answerRef = useRef<HTMLInputElement>(null)
  const supplementRef = useRef<HTMLTextAreaElement>(null)
  const focusAfterSwitch = useRef(false)
  // 选项按钮按位置存一份引用：↑ / ↓ 在「选项 → 自定义回复框」之间走，走到哪一项就聚焦哪一项。
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([])

  // 作答进度按审批 id 落本地存储：界面重载后同一张问题卡接着选。
  useEffect(() => {
    writeAgentQuestionDraft(request.id, { index, answers, supplement })
  }, [request.id, index, answers, supplement])

  // index === questions.length 即「补充」步骤：默认不进入，只有点「补充」或最后一题按「下一题」才跳过去；不写就等同原流程。
  const onSupplement = questions.length > 0 && index >= questions.length
  const supplementNote = supplement.trim()
  // 每题选项底部固定的兜底选项：选了它就等同让 Agent 自己拍板。
  const decideOption = t('localAgent.approval.questionDecideOption')
  const current: ApprovalQuestion | undefined = onSupplement ? undefined : questions[index]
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
    if (selected.length > 0 && index < questions.length - 1) goTo(index + 1)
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

  /** 跳到某一题：position === questions.length 即「补充」步骤。 */
  const goTo = (position: number) => {
    if (submitting) return
    focusAfterSwitch.current = true
    setIndex(Math.min(Math.max(0, position), questions.length))
  }

  /** 上一题：从「补充」往左回到最后一题。 */
  const goPrev = () => goTo(onSupplement ? questions.length - 1 : index - 1)

  /** 下一题：最后一题再往右就进入「补充」。 */
  const goNext = () => goTo(index + 1)

  /** 进入补充步骤：排在最后一题之后，返回时回到最后一题。 */
  const openSupplement = () => goTo(questions.length)

  // 切题（点胶囊、按方向键）后焦点回到作答框：补充步骤落到补充框，其余落到自定义回复框。
  useEffect(() => {
    if (!focusAfterSwitch.current) return
    focusAfterSwitch.current = false
    // 卡片收起时作答区是零高度，不把焦点塞进看不见的输入框。
    if (collapsed) return
    const field = onSupplement ? supplementRef.current : answerRef.current
    field?.focus()
  }, [index, onSupplement, collapsed])

  /** ↑ / ↓ 在「选项 + 自定义回复框」这一列里走一圈；焦点落到哪一项就聚焦哪一项，走到输入框就是自动聚焦，回车/空格再选定。 */
  const moveFieldBy = (step: 1 | -1): boolean => {
    if (!current) return false
    const fields: HTMLElement[] = []
    for (let position = 0; position < current.options.length + 1; position += 1) {
      const node = optionRefs.current[position]
      if (node) fields.push(node)
    }
    if (answerRef.current) fields.push(answerRef.current)
    const from = fields.indexOf(document.activeElement as HTMLElement)
    if (from < 0) return false
    fields[(from + step + fields.length) % fields.length]?.focus()
    return true
  }

  /** ← / → 切题；↑ / ↓ 在选项那一列里上下走，走过最后一个选项就是自定义回复框（自动聚焦）。 */
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (!canSwitchQuestionByCaret(event.target, event.key)) return
      event.preventDefault()
      if (event.key === 'ArrowLeft') goPrev()
      else goNext()
      return
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    // 补充步骤只有多行输入框：上下要留给光标与换行。
    if (submitting || !current || event.target instanceof HTMLTextAreaElement) return
    if (!moveFieldBy(event.key === 'ArrowDown' ? 1 : -1)) return
    event.preventDefault()
  }

  const submit = () => {
    if (submitting) return
    // 写了补充就允许提交：没答的题保持未答，Agent 会同时看到补充那句话。
    if (!allAnswered && !supplementNote) {
      const firstMissing = answered.findIndex((value) => !value)
      if (firstMissing >= 0) goTo(firstMissing)
      return
    }
    setSubmitting(true)
    const payload = questions.map((_, position) => valuesOf(answers[position] ?? { selected: [], draft: '' }))
    Promise.resolve(onDecision(true, false, payload, supplementNote || undefined)).finally(() => {
      clearAgentQuestionDraft(request.id)
      setSubmitting(false)
    })
  }

  return (
    <div className="mx-auto mb-2.5 w-full max-w-[840px] overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-[14px]" onKeyDown={handleKeyDown}>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
          <span className="shrink-0 text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.approval.questionTitle')}</span>
          {request.context?.subagent ? (
            <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]" title={request.context.subagent.goal}>
              {t('localAgent.subagent.questionTag')}
            </span>
          ) : null}
          {questions.length > 1 ? <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{onSupplement ? t('localAgent.approval.supplementTitle') : t('localAgent.approval.questionProgress', { current: String(index + 1), total: String(questions.length) })}</span> : null}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {questions.length > 1 || onSupplement ? (
              <>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                  onClick={goPrev}
                  disabled={(!onSupplement && index === 0) || submitting}
                  title={t('localAgent.approval.questionPrev')}
                  aria-label={t('localAgent.approval.questionPrev')}
                >
                  <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
                {onSupplement ? null : (
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                    onClick={goNext}
                    disabled={submitting}
                    title={index >= questions.length - 1 ? t('localAgent.approval.supplementTitle') : t('localAgent.approval.questionNext')}
                    aria-label={index >= questions.length - 1 ? t('localAgent.approval.supplementTitle') : t('localAgent.approval.questionNext')}
                  >
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </button>
                )}
              </>
            ) : null}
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
        </div>

        {collapsed ? <p className="truncate text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{(onSupplement ? supplementNote || t('localAgent.approval.supplementTitle') : current?.question) ?? ''}</p> : null}

        <div className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'}`}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist">
                {questions.length > 1 &&
                  questions.map((item, position) => {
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
                        onClick={() => goTo(position)}
                        disabled={submitting}
                      >
                        {done && !active ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : position + 1}
                      </button>
                    )
                  })}
                {/* 补充步骤排在最后一题后面：占位一个小胶囊，点它才跳过去，不影响顺着答题的主流程。 */}
                {questions.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={onSupplement}
                    className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors ${
                      onSupplement ? 'border-[color:var(--color-primary)]/50 bg-[color:var(--color-primary)]/10 text-[color:var(--color-foreground)]' : 'border-dashed border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'
                    }`}
                    onClick={openSupplement}
                    disabled={submitting}
                    title={t('localAgent.approval.supplementTitle')}
                  >
                    <Plus className="h-2.5 w-2.5" strokeWidth={2.6} />
                    {t('localAgent.approval.supplementChip')}
                  </button>
                )}
              </div>

              {current ? (
                <>
                  <p className="text-[12px] leading-6 whitespace-pre-wrap text-[color:var(--color-foreground)]">
                    {current.question}
                    {current.multiple ? <span className="ml-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.questionMultipleHint')}</span> : null}
                  </p>
                  <div className="flex flex-col gap-1.5" role={current.multiple ? 'group' : 'radiogroup'}>
                    {[...current.options, decideOption].map((option, position) => {
                      const active = (answers[index]?.selected ?? []).includes(option)
                      return (
                        <button
                          key={option}
                          type="button"
                          role={current.multiple ? 'checkbox' : 'radio'}
                          aria-checked={active}
                          className={`inline-flex min-h-8 w-full items-center gap-2 rounded-[10px] border px-3 py-1.5 text-left text-[11px] leading-5 transition-colors outline-none focus-visible:border-[color:var(--color-primary)]/45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--color-primary)]/40 disabled:opacity-50 ${
                            active ? 'border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/10 text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
                          }`}
                          onClick={() => toggleOption(option)}
                          disabled={submitting}
                          ref={(node) => {
                            // 位置即箭头键的行走次序：选项在前，自定义回复框在最后。
                            optionRefs.current[position] = node
                          }}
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
              ) : (
                <div className="flex flex-col gap-1.5">
                  <p className="text-[12px] leading-6 whitespace-pre-wrap text-[color:var(--color-foreground)]">{t('localAgent.approval.supplementHint')}</p>
                  <Textarea
                    className="min-h-[76px]"
                    textSize="xs"
                    rows={3}
                    value={supplement}
                    onChange={(event) => setSupplement(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault()
                        submit()
                      }
                    }}
                    placeholder={t('localAgent.approval.supplementPlaceholder')}
                    autoFocus
                    disabled={submitting}
                    ref={supplementRef}
                  />
                </div>
              )}

              <div className={`flex items-center gap-2 ${current ? '' : 'justify-end'}`}>
                {current ? (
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
                    ref={answerRef}
                  />
                ) : null}
                <button
                  type="button"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover disabled:bg-[color:var(--color-accent)] disabled:text-[color:var(--color-muted-foreground)]"
                  onClick={submit}
                  disabled={submitting || (!allAnswered && !supplementNote)}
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
