import { type TouchEvent as ReactTouchEvent, useEffect, useRef, useState } from 'react'
import { clearAgentQuestionDraft, readAgentQuestionDraft, writeAgentQuestionDraft } from '../lib/agentQuestionDraft'
import { formatRelative } from '../lib/format'
import type { ApprovalView } from '../state/appStore'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, FileIcon, HelpIcon, PlusIcon, ShieldIcon, TerminalIcon } from './icons'

type Respond = (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => void

function kindLabel(kind: string): string {
  switch (kind) {
    case 'command':
      return '命令执行'
    case 'question':
      return '提问'
    case 'file-write':
      return '文件写入'
    case 'browser-tab':
      return '浏览器标签'
    case 'browser-download':
      return '浏览器下载'
    default:
      return kind
  }
}

function kindTitle(approval: ApprovalView): string {
  if (approval.kind === 'question') return 'Agent 需要你的决定'
  if (approval.kind === 'file-write') return approval.context?.fileOperation === 'delete' ? '删除文件需要确认' : '写入文件需要确认'
  if (approval.kind === 'browser-tab') return 'Agent 想访问其他标签页'
  if (approval.kind === 'browser-download') return '下载文件需要确认'
  return '命令需要确认'
}

function kindIcon(approval: ApprovalView) {
  if (approval.kind === 'command') return <TerminalIcon size={15} />
  if (approval.kind === 'file-write') return <FileIcon size={15} />
  if (approval.kind === 'question') return <HelpIcon size={15} />
  return <ShieldIcon size={15} />
}

export function isDesktopOnlyApproval(approval: ApprovalView): boolean {
  return approval.danger === true || (approval.kind === 'file-write' && approval.context?.permanent === true)
}

/**
 * 提问卡：手机上直接作答，不必回电脑。
 * 一次只显示一题——左右滑动（或点箭头、圆点）切题，最后一题之后是「补充」步骤，
 * 不再把所有题目堆在一张卡里。
 * 逻辑与桌面 `AgentQuestionPanel` 一致：每题末尾追加「让 Agent 自己决定」选项，
 * 选它就算这题答了（把取舍交回 Agent）；每题的答案是选项原文 + 自定义输入，
 * 全部题都答了（或写了补充）才能提交。
 */
function QuestionBody({ approval, busy, onAnswer }: { approval: ApprovalView; busy?: boolean; onAnswer: (answers: string[][], supplement?: string) => void }) {
  const questions = approval.questions ?? []
  // 作答进度按审批 id 存本地：卡片重挂载（切会话、网页/App 重载）后接着选，和桌面一致。
  const [stored] = useState(() => readAgentQuestionDraft(approval.id, questions.length))
  const [selected, setSelected] = useState<string[][]>(() => stored?.answers.map((answer) => answer.selected) ?? questions.map(() => []))
  const [drafts, setDrafts] = useState<string[]>(() => stored?.answers.map((answer) => answer.draft) ?? questions.map(() => ''))
  const [supplement, setSupplement] = useState(() => stored?.supplement ?? '')
  /** 当前停在第几题；等于 questions.length 时是最后一题之后的「补充」步骤。 */
  const [index, setIndex] = useState(() => Math.min(stored?.index ?? 0, questions.length))
  /** 切题方向只影响滑入的动效，往回翻和往前走的手感不一样。 */
  const [direction, setDirection] = useState<'next' | 'prev'>('next')
  const swipeStart = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    writeAgentQuestionDraft(approval.id, {
      index,
      answers: selected.map((row, position) => ({ selected: row, draft: drafts[position] ?? '' })),
      ...(supplement ? { supplement } : {}),
    })
  }, [approval.id, index, selected, drafts, supplement])

  const onSupplement = index >= questions.length
  const current = onSupplement ? undefined : questions[index]
  const note = supplement.trim()
  // 与桌面 `localAgent.approval.questionDecideOption` 同一句：每题末尾的兜底选项，选了就是把取舍交回 Agent。
  const decideOption = '让 Agent 自己决定'

  /** 每题的值 = 选中的选项 + 自定义输入（有就一起交给 Agent，和桌面端一致）。 */
  const valuesOf = (position: number): string[] => {
    const picked = selected[position] ?? []
    const draft = (drafts[position] ?? '').trim()
    return draft ? [...picked, draft] : picked
  }
  const answered = questions.map((_, position) => valuesOf(position).length > 0)
  const unanswered = answered.filter((value) => !value).length
  const allAnswered = answered.length > 0 && unanswered === 0
  const canSubmit = !busy && (allAnswered || Boolean(note))

  const goTo = (position: number) => {
    if (busy) return
    const clamped = Math.min(Math.max(0, position), questions.length)
    if (clamped === index) return
    setDirection(clamped > index ? 'next' : 'prev')
    setIndex(clamped)
  }

  const toggle = (position: number, option: string) => {
    const multiple = questions[position]?.multiple === true
    const previousRow = selected[position] ?? []
    // 单选再点一次已选项就是取消：桌面面板同样保留已写的自定义文字，不把它默默清掉。
    const nextRow = multiple ? (previousRow.includes(option) ? previousRow.filter((item) => item !== option) : [...previousRow, option]) : previousRow[0] === option ? [] : [option]
    setSelected((previous) => previous.map((row, at) => (at === position ? nextRow : row)))
    // 选中了某个选项就清掉这题的自定义文字，一题只留一条决定；并直接翻到下一题（最后一题留在原地，方便回看）。
    if (multiple) return
    if (nextRow.length > 0) setDrafts((previous) => previous.map((text, at) => (at === position ? '' : text)))
    if (position < questions.length - 1) goTo(position + 1)
  }

  const changeDraft = (position: number, value: string) => {
    setDrafts((previous) => previous.map((text, at) => (at === position ? value : text)))
    const multiple = questions[position]?.multiple === true
    // 自己写答案时单选选项让位：一题只留一条决定。
    if (!multiple && value.trim()) setSelected((previous) => previous.map((row, at) => (at === position ? [] : row)))
  }

  /** 从输入框起手不拦（那里是选光标/选区），其余区域横向位移足够大才切题。 */
  const startSwipe = (event: ReactTouchEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('input, textarea')) {
      swipeStart.current = null
      return
    }
    const touch = event.touches[0]
    swipeStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null
  }

  const endSwipe = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = swipeStart.current
    swipeStart.current = null
    const touch = event.changedTouches[0]
    if (!start || !touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    // 斜着划或纵向滚动不算切题：横向要明显大于纵向，避免和页面滚动打架。
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.4) return
    goTo(index + (dx < 0 ? 1 : -1))
  }

  return (
    <>
      <div className="ap-pager" onTouchStart={startSwipe} onTouchEnd={endSwipe}>
        <div className="ap-pager-head">
          <span className="ap-pager-step">{onSupplement ? '补充说明' : questions.length > 1 ? `第 ${index + 1}/${questions.length} 题` : '问题'}</span>
          {questions.length > 1 ? (
            <div className="ap-pager-dots">
              {questions.map((question, position) => (
                <button key={`${approval.id}-dot-${position}-${question.question}`} type="button" className={`ap-dot${position === index ? ' on' : ''}${answered[position] ? ' done' : ''}`} aria-label={`第 ${position + 1} 题`} aria-current={position === index} disabled={busy} onClick={() => goTo(position)} />
              ))}
            </div>
          ) : null}
          <div className="ap-pager-nav">
            <button type="button" className="icon-btn icon-btn-xs" aria-label="上一题" disabled={busy || index === 0} onClick={() => goTo(index - 1)}>
              <ChevronLeftIcon size={15} />
            </button>
            <button type="button" className="icon-btn icon-btn-xs" aria-label={index >= questions.length - 1 ? '补充说明' : '下一题'} disabled={busy || index >= questions.length} onClick={() => goTo(index + 1)}>
              {index >= questions.length - 1 ? <PlusIcon size={14} /> : <ChevronRightIcon size={15} />}
            </button>
          </div>
        </div>

        <div key={index} className={`ap-pager-body ${direction}`}>
          {current ? (
            <>
              <div className="ap-question-text">
                <span>{current.question}</span>
                {current.multiple ? <span className="ap-question-hint">可多选</span> : null}
              </div>
              <div className="ap-options">
                {[...current.options, decideOption].map((option, position) => {
                  const active = (selected[index] ?? []).includes(option)
                  return (
                    <button key={option} type="button" className={`ap-option${active ? ' on' : ''}`} aria-pressed={active} disabled={busy} onClick={() => toggle(index, option)}>
                      <span className={`ap-mark${current.multiple ? ' square' : ''}`}>{active ? <CheckIcon size={9} /> : null}</span>
                      <span className="ap-option-text">{option}</span>
                      {position === 0 ? <span className="ap-option-tag">推荐</span> : null}
                    </button>
                  )
                })}
              </div>
              <input className="ap-custom" value={drafts[index] ?? ''} placeholder="都不合适？写下你的答案" disabled={busy} onChange={(event) => changeDraft(index, event.target.value)} />
            </>
          ) : (
            <textarea className="ap-note-field" rows={3} value={supplement} placeholder="补充说明（可选）：不属于任何一题，Agent 会单独看到" disabled={busy} onChange={(event) => setSupplement(event.target.value)} />
          )}
        </div>

        {busy || canSubmit ? null : <div className="ap-context">{onSupplement || note ? '写了补充就能直接提交。' : `还有 ${unanswered} 题没答，答完才能提交。`}</div>}
      </div>

      <div className="ap-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!canSubmit}
          onClick={() => {
            onAnswer(
              questions.map((_, position) => valuesOf(position)),
              note || undefined,
            )
            // 提交即收尾：和桌面一样，不管回执成不成功都把这张卡的存档清掉。
            clearAgentQuestionDraft(approval.id)
          }}
        >
          <CheckIcon size={13} />
          提交回答
        </button>
      </div>
    </>
  )
}

export function ApprovalCard({ approval, onRespond, busy }: { approval: ApprovalView; onRespond: Respond; busy?: boolean }) {
  const desktopOnly = isDesktopOnlyApproval(approval)
  const danger = approval.danger === true || approval.context?.permanent === true
  const isQuestion = approval.kind === 'question' && (approval.questions?.length ?? 0) > 0
  const subagent = approval.context?.subagent

  return (
    <div className={`card approval${danger ? ' danger-strip' : ''}`}>
      <div className="ap-head">
        <span className={`ap-ic${desktopOnly ? '' : ' warn'}`}>{kindIcon(approval)}</span>
        <div className="ap-title">
          {kindTitle(approval)}
          <div className="ap-sub">
            {kindLabel(approval.kind)} · {formatRelative(approval.createdAt)}
            {approval.context?.projectId ? ` · ${approval.context.projectId.slice(0, 6)}` : ''}
            {subagent ? ' · 子 Agent' : ''}
          </div>
        </div>
        <span className={`chip ${desktopOnly ? 'chip-danger' : 'chip-warn'}`}>{desktopOnly ? '需电脑确认' : isQuestion ? '待回答' : '待处理'}</span>
      </div>

      {isQuestion ? (
        <QuestionBody approval={approval} busy={busy || desktopOnly} onAnswer={(answers, supplement) => onRespond(approval.id, true, false, answers, supplement)} />
      ) : (
        <>
          <div className="cmd">{approval.command}</div>

          {approval.cwd ? <div className="ap-context">工作区 {approval.cwd}</div> : null}

          {desktopOnly ? (
            <div className="banner warn" style={{ marginTop: 9 }}>
              高危操作仅可在电脑上确认，远程端保持挂起。
            </div>
          ) : null}

          <div className="ap-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, false)}>
              <CloseIcon size={13} />
              拒绝
            </button>
            {approval.kind === 'command' && !approval.danger ? (
              <button type="button" className="btn btn-quiet btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, true, true)}>
                本会话允许
              </button>
            ) : null}
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, true)}>
              <CheckIcon size={13} />
              允许一次
            </button>
          </div>
        </>
      )}
    </div>
  )
}
