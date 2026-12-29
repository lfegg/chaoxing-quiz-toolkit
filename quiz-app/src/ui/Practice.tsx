import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  CircleCheck,
  CircleX,
  ClipboardList,
  FileText,
  Flag,
  ListOrdered,
  NotebookPen,
  RotateCcw,
  Shuffle,
  Star,
  X,
  History,
  BookOpenCheck,
  BookmarkPlus,
} from 'lucide-react'
import { answered, blocked, grade, isPending, type ProgressChange } from '../core/learning'
import type { Answer, QuestionItem, QuestionProgress } from '../core/types'
import { act, current, edit, finish, history, newRound, useWorkspace, type Context } from './workspace'
import { db } from '../db/database'
import { IconButton, isModal, rangeText, report, resultText, show, textAnswer, titleOf, typeText } from './ui'
import { Rich } from './Rich'

function AnswerView({ q, value }: { q: QuestionItem; value: Answer | null }) {
  if (q.grading.kind === 'fill' || q.grading.kind === 'choice')
    return <span className="plain">{textAnswer(value)}</span>
  return (
    <>
      {(Array.isArray(value) ? value : [value]).map((v, i) => (
        <Rich key={i} text={v || '未作答'} bankId={q.bankId} />
      ))}
    </>
  )
}

function ReviewActions({ q, p, close }: { q: QuestionItem; p: QuestionProgress; close?: () => void }) {
  const includePartial = useWorkspace((st) => st.includePartial)
  const pending = isPending(q, p, includePartial)
  function toggle(manual: ProgressChange['manual']) {
    void edit(q.key, { manual })
    close?.()
  }
  return (
    <div className={close ? 'actions' : 'row wrap'}>
      <button className={close ? 'btn' : 'link'} onClick={() => toggle(pending ? 'exclude' : 'include')}>
        {!close && <BookmarkPlus />}
        {pending ? '移出待重练' : '加入待重练'}
      </button>
      <button
        className={close ? 'btn primary' : 'link'}
        onClick={() => toggle(p.mastered ? 'unmaster' : 'master')}
      >
        {!close && <CheckCheck />}
        {p.mastered ? '取消掌握' : '标为已掌握'}
      </button>
    </div>
  )
}

export function origin(q: QuestionItem, p: QuestionProgress) {
  return show('原卷记录', (close) => (
    <>
      <div className="record">
        <strong>原卷作答</strong>
        <span>{q.originIsCorrect === null ? '对错未标注' : q.originIsCorrect ? '原卷正确' : '原卷错误'}</span>
        <div className="col-span-full">
          <AnswerView q={q} value={q.originUserAnswer} />
        </div>
        <small>
          原卷得分 {q.originScore ?? '未标注'}　满分 {q.maxScore ?? '未标注'}
        </small>
      </div>
      <div>上次练习作答　{textAnswer(p.lastUserAnswer)}</div>
      <p className="muted">
        已练 {p.attemptCount} 次 · 全错 {p.wrongCount} 次 · 半对 {p.partialCount} 次 · 连续答对{' '}
        {p.currentStreak} 次<br />
        {p.mastered ? '已掌握' : p.dueOn ? '下次复习 ' + p.dueOn : '暂无复习安排'}
      </p>
      {q.warnings.map((s, i) => (
        <p className="warning" key={i}>
          {s}
        </p>
      ))}
      <ReviewActions q={q} p={p} close={close} />
    </>
  ))
}

function Feedback({ ctx }: { ctx: Context }) {
  const { item, q, p } = current(ctx)
  const attempt = useLiveQuery(() => db.attempts.get(item.attemptId), [item.attemptId, item.state])
  const f = grade(q, item.answer ?? '', ctx.s.gradingOptions)
  const result = attempt?.result
  const pending = item.state === 'pendingSelf'
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.scrollIntoView({ block: 'nearest' })
  }, [item.state])
  return (
    <div ref={ref} className="feedback">
      <h3 className={result || 'muted'}>
        {result === 'correct' ? <CircleCheck /> : result === 'wrong' ? <CircleX /> : <ClipboardList />}
        {result
          ? resultText[result] + (attempt.gradedBy === 'self' ? ' · 自评' : '')
          : pending
            ? '对照参考答案自评'
            : item.state === 'omitted'
              ? '本轮未答'
              : '已提交'}
      </h3>
      <div className="compare">
        <b>你的作答</b>
        <span className="plain">{textAnswer(item.answer)}</span>
        <b>参考答案</b>
        <div>
          <AnswerView q={q} value={q.correctAnswer} />
        </div>
        {f && !!f.blanks.length && (
          <>
            <b>逐空反馈</b>
            <div className="row wrap">
              {f.blanks.map((ok, i) => (
                <span key={i} className={ok ? 'correct' : 'wrong'}>
                  {i + 1} {ok ? '✓' : '✕'}
                </span>
              ))}
            </div>
          </>
        )}
        {q.type === 'multi' && f && f.result === 'wrong' && (
          <>
            <b>选项对比</b>
            <span>
              漏选 {f.missed.join('、') || '无'}　错选 {f.extra.join('、') || '无'}
            </span>
          </>
        )}
        <b>答案解析</b>
        <Rich text={q.analysis || '源页面未提供解析'} bankId={q.bankId} />
      </div>
      {pending ? (
        <div className="row wrap">
          {(['wrong', 'partial', 'correct'] as const).map((r) => (
            <button key={r} className={'btn ' + r} onClick={() => act({ type: 'self', result: r })}>
              {r === 'partial' ? '部分掌握' : resultText[r]}
            </button>
          ))}
        </div>
      ) : (
        <ReviewActions q={q} p={p} />
      )}
    </div>
  )
}

function choiceState(checked: boolean, correct?: boolean) {
  if (correct) return 'right'
  if (!checked) return ''
  return correct === false ? 'bad' : 'picked'
}

export function Practice({ ctx, drawer }: { ctx: Context; drawer: boolean }) {
  const { s, bank, exam } = ctx
  const { q, p, item } = current(ctx)
  const { instant, shuffled } = useWorkspace()
  const [draft, setDraft] = useState<Answer | null>(item.answer)
  const [note, showNote] = useState(!!p.note)
  const ref = useRef<HTMLTextAreaElement>(null)
  const locked = !['empty', 'draft'].includes(item.state) || s.status !== 'active'
  const self = q.grading.kind === 'self'
  const missing = blocked(q, bank)
  const canSubmit = !exam && !locked && !missing && (self || answered(draft))
  const last = s.cursor === s.items.length - 1
  const active = s.status === 'active'
  const multi = q.type === 'multi'
  const choices = multi || q.type === 'single' || q.type === 'judge'
  const answerKeys = locked && q.grading.kind === 'choice' ? q.grading.keys : undefined
  const picked = Array.isArray(draft) ? draft : [draft]
  function write(answer: Answer) {
    if (locked) return
    setDraft(answer)
    void act({ type: 'answer', answer }, s)
  }
  function choose(key: string) {
    if (locked) return
    if (multi) {
      const keys = Array.isArray(draft) ? draft : []
      write(keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key])
    } else {
      write(key)
      if (!exam && instant && !missing) void act({ type: 'submit' }, s)
    }
  }
  const star = () => edit(q.key, { isFavorite: !p.isFavorite })
  const go = (delta: number) => {
    if (s.items[s.cursor + delta]) void act({ type: 'go', cursor: s.cursor + delta }, s)
  }
  useEffect(() => {
    function hot(e: KeyboardEvent) {
      if (
        drawer ||
        e.repeat ||
        e.defaultPrevented ||
        isModal() ||
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey
      )
        return
      const el = e.target as HTMLElement
      if (el.closest('input,textarea,select,[contenteditable="true"]')) return
      const key = e.key.toUpperCase()
      if (e.shiftKey) {
        if (exam) return
        if (key === 'F') void star()
        else if (key === 'R') void newRound(ctx, 'practice', 'mistakes', ctx.counts.pending).catch(report)
        else if (key === 'M') void edit(q.key, { manual: p.mastered ? 'unmaster' : 'master' })
        else return
      } else if (key === 'ARROWLEFT') go(-1)
      else if (key === 'ARROWRIGHT') go(1)
      else if (key === 'ENTER' && !el.closest('button,a,summary')) {
        if (canSubmit) void act({ type: 'submit' }, s)
        else if (exam || (locked && item.state !== 'pendingSelf')) go(1)
      } else if (choices && !locked) {
        const opt = /^[1-9]$/.test(key) ? q.options[Number(key) - 1] : q.options.find((o) => o.key === key)
        if (!opt) return
        choose(opt.key)
      } else return
      e.preventDefault()
    }
    document.addEventListener('keydown', hot)
    return () => document.removeEventListener('keydown', hot)
  })
  function toggleNote() {
    showNote(!note)
    if (!note)
      requestAnimationFrame(() => {
        ref.current?.scrollIntoView({ block: 'nearest' })
        ref.current?.focus()
      })
  }
  const end = () => finish(ctx).catch(report)
  return (
    <main className="practice">
      <div className="scroll">
        <div className="paper">
          <header className="practice-head">
            <h1 title={titleOf(bank)}>{titleOf(bank)}</h1>
            <button className="link" onClick={() => newRound(ctx, s.mode).catch(report)}>
              {shuffled ? <Shuffle /> : <ListOrdered />}
              {s.source === 'all'
                ? (shuffled ? '随机' : '顺序') + (s.mode === 'practice' ? '练习' : '自测')
                : rangeText[s.source]}
              <ChevronDown />
            </button>
            <IconButton title="练习记录" onClick={() => history(ctx).catch(report)}>
              <History />
            </IconButton>
          </header>
          <article className="card">
            <div className="question-bar">
              <div className="question-meta">
                <div className="position">
                  <strong>{String(s.cursor + 1).padStart(2, '0')}</strong> / {s.items.length}
                </div>
                <span className="badge">{typeText[q.type]}</span>
                <small>{q.maxScore === null ? '满分未标注' : q.maxScore + ' 分'}</small>
              </div>
              {!exam && (
                <>
                  <IconButton
                    className={p.isFavorite ? 'starred' : ''}
                    title={p.isFavorite ? '取消收藏' : '收藏本题'}
                    onClick={star}
                  >
                    <Star fill={p.isFavorite ? 'currentColor' : 'none'} />
                  </IconButton>
                  <IconButton className={note ? 'accent' : ''} title="个人笔记" onClick={toggleNote}>
                    <NotebookPen />
                  </IconButton>
                  <IconButton title="原卷记录" onClick={() => origin(q, p)}>
                    <FileText />
                  </IconButton>
                </>
              )}
              {exam && (
                <button
                  className={'link ' + (item.flagged ? 'starred' : '')}
                  onClick={() => act({ type: 'flag' })}
                >
                  <Flag fill={item.flagged ? 'currentColor' : 'none'} />
                  {item.flagged ? '取消疑问' : '标记疑问'}
                </button>
              )}
            </div>
            {(shuffled || s.source !== 'all') && <small>原卷第 {q.index} 题</small>}
            {!exam &&
              q.warnings.map((w, i) => (
                <p key={i} className="warning">
                  {w}
                </p>
              ))}
            <div className={'stem ' + (bank.courseTitle === '示例题库' ? 'sample' : '')}>
              <Rich text={q.stem} bankId={q.bankId} fill={q.type === 'fill'} />
            </div>
            {missing && <p className="warning">缺少关键图片，暂时无法判分。可跳过本题或导入原 ZIP 补图。</p>}
            {choices ? (
              <div className="choices">
                {q.options.map((o) => {
                  const checked = picked.includes(o.key)
                  const state = choiceState(checked, answerKeys?.includes(o.key))
                  const missed = multi && state === 'right' && !checked
                  const description = 'option-' + o.key
                  return (
                    <button
                      key={o.key}
                      aria-label={'选项 ' + o.key + (missed ? '，漏选' : '')}
                      aria-describedby={description}
                      aria-pressed={checked}
                      disabled={locked}
                      className={'choice ' + state + (missed ? ' missed' : '')}
                      onClick={() => choose(o.key)}
                    >
                      <span className={multi ? 'letter square' : 'letter'}>
                        {/* Clip Chromium's trailing line-break highlight to the centered letter. */}
                        <span className="overflow-clip leading-tight">{o.key}</span>
                      </span>
                      <div id={description} className="min-w-0">
                        <Rich text={o.text} bankId={q.bankId} />
                        {state === 'right' && <span className="sr-only">正确选项</span>}
                        {state === 'bad' && <span className="sr-only">错误选项</span>}
                      </div>
                      <span className="choice-mark" aria-hidden="true">
                        {missed && '漏选'}
                        {state === 'bad' && <X />}
                        {!missed && (state === 'right' || (multi && state === 'picked')) && <Check />}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : q.type === 'fill' && Array.isArray(q.correctAnswer) ? (
              <div className="stack">
                {q.correctAnswer.map((_, i) => (
                  <label key={i}>
                    第 {i + 1} 空
                    <input
                      aria-label={'第 ' + (i + 1) + ' 空'}
                      readOnly={locked}
                      placeholder="输入答案"
                      value={Array.isArray(draft) ? draft[i] || '' : ''}
                      onChange={(e) => {
                        const a = Array.from({ length: (q.correctAnswer as string[]).length }, (_, j) =>
                          Array.isArray(draft) ? draft[j] || '' : '',
                        )
                        a[i] = e.target.value
                        write(a)
                      }}
                    />
                  </label>
                ))}
              </div>
            ) : (
              <textarea
                aria-label="作答"
                readOnly={locked}
                placeholder="写下你的解题过程或答案…"
                rows={6}
                value={String(draft ?? '')}
                onChange={(e) => write(e.target.value)}
              />
            )}
            {!exam && self && (
              <p className="muted mt-3">{q.grading.kind === 'self' && q.grading.reason} · 本题需自评</p>
            )}
            {locked && !exam && <Feedback ctx={ctx} />}
            {!exam && note && (
              <div className="notes">
                <h3>个人笔记</h3>
                <textarea
                  ref={ref}
                  aria-label="个人笔记"
                  placeholder="记录思路或易错点，自动保存…"
                  rows={3}
                  defaultValue={p.note}
                  onChange={(e) => edit(q.key, { note: e.target.value })}
                />
              </div>
            )}
          </article>
          <div className="under-card">
            {!exam && s.mode === 'practice' && (
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={instant}
                  onChange={(e) => {
                    localStorage.instant = e.target.checked ? 'yes' : 'no'
                    useWorkspace.setState({ instant: e.target.checked })
                  }}
                />
                点选即判
              </label>
            )}
            <span className="spacer" />
            {!exam && (
              <button className="link" onClick={end}>
                <BookOpenCheck />
                {active ? '结束练习' : s.status === 'awaitingSelf' ? '待自评 · 查看结果' : '查看结果'}
              </button>
            )}
          </div>
        </div>
      </div>
      <footer className="dock">
        <div className="dock-inner">
          <button className="btn prev" disabled={!s.cursor} onClick={() => go(-1)}>
            <ArrowLeft />
            上一题
          </button>
          <span className="spacer" />
          {locked && active && !exam && (
            <button className="link" onClick={() => act({ type: 'redo' })}>
              <RotateCcw />
              重做本题
            </button>
          )}
          {exam && (
            <button className="btn" onClick={end}>
              交卷
            </button>
          )}
          {!exam && !locked && (
            <button
              className="btn primary submit"
              disabled={!canSubmit}
              onClick={() => act({ type: 'submit' })}
            >
              {self ? '显示参考答案' : '提交答案'}
              <Check />
            </button>
          )}
          {!last ? (
            <button className={'btn ' + (locked || exam ? 'primary' : '')} onClick={() => go(1)}>
              下一题
              <ArrowRight />
            </button>
          ) : (
            locked && (
              <button className="btn primary" onClick={active ? end : () => newRound(ctx).catch(report)}>
                {active ? '完成练习' : '新开一轮'}
              </button>
            )
          )}
        </div>
      </footer>
    </main>
  )
}
