import { useState } from 'react'
import { create } from 'zustand'
import { answered, blocked, sessionResult, stats } from '../core/learning'
import {
  db,
  editProgress,
  startSession,
  updateSession,
  type ProgressChange,
  type SessionAction,
} from '../db/database'
import type { BankRecord, PracticeMode, QuestionItem, QuestionProgress, Session } from '../core/types'
import { confirmAction, notify, rangeText, report, show, titleOf, typeText } from './ui'

interface Workspace {
  session?: Session
  save: '已保存' | '保存中' | { error: string }
  ready: boolean
  instant: boolean
  includePartial: boolean
  shuffled: boolean
}
export const useWorkspace = create<Workspace>(() => ({
  save: '已保存',
  ready: false,
  instant: localStorage.instant === 'yes',
  includePartial: localStorage.partial !== 'no',
  shuffled: false,
}))
const state = useWorkspace.getState
const set = useWorkspace.setState
let pending = Promise.resolve()
let pendingCount = 0
const unsaved: Array<() => Promise<void>> = []

// Keep writes ordered even when the next key is pressed before IndexedDB resolves.
export function queue(work: () => Promise<void>) {
  pendingCount++
  if (!unsaved.length) set({ save: '保存中' })
  pending = pending.then(async () => {
    if (!unsaved.length) {
      try {
        await work()
      } catch (e) {
        unsaved.push(work)
        set({ save: { error: e instanceof Error ? e.message : String(e) } })
      }
    } else unsaved.push(work)
    if (--pendingCount === 0 && !unsaved.length) set({ save: '已保存' })
  })
  return pending
}
export async function retrySave() {
  await pending
  for (const task of unsaved.splice(0)) void queue(task)
}
export async function flush() {
  await pending
  if (unsaved.length) throw Error('保存未完成，请重试。若其他窗口改动了本轮，请刷新页面。')
}
export function edit(key: string, change: ProgressChange) {
  return queue(async () => {
    await editProgress(key, change)
  })
}
export function act(action: SessionAction, expected = state().session) {
  return queue(async () => {
    const current = state().session
    if (!current || !expected || expected.id !== current.id) return
    if (
      action.type !== 'go' &&
      current.items[current.cursor].attemptId !== expected.items[expected.cursor].attemptId
    )
      return
    const session = await updateSession(current, action)
    set({ session })
    if (action.type === 'finish' || (action.type === 'self' && session.status === 'completed'))
      void results(session).catch(report)
  })
}
async function load(session: Session) {
  await db.settings.bulkPut([
    { key: 'lastActiveBankId', value: session.bankId },
    { key: 'lastSessionId:' + session.bankId, value: session.id },
  ])
  set({ session, shuffled: !!(await db.settings.get('shuffle:' + session.id)) })
}
const bankQuestions = (id: string) => db.questions.where('bankId').equals(id).sortBy('index')
async function createRound(
  bankId: string,
  mode: PracticeMode,
  source: Session['source'],
  keys: string[],
  shuffle = false,
) {
  await flush()
  const session = await startSession(bankId, mode, source, keys, shuffle)
  set({ session, shuffled: shuffle })
  if (shuffle) await db.settings.put({ key: 'shuffle:' + session.id, value: 'yes' })
}
export async function openBank(bankId?: string, auto = false) {
  await flush()
  if (!bankId) bankId = (await db.settings.get('lastActiveBankId'))?.value
  const b = (bankId && (await db.banks.get(bankId))) || (await db.banks.orderBy('sortOrder').first())
  if (!b) {
    set({ session: undefined, ready: true })
    return
  }
  const prev = state().session
  if (
    !auto &&
    prev?.bankId !== b.id &&
    prev?.mode === 'exam' &&
    prev.status === 'active' &&
    !(await confirmAction(
      '暂离自测',
      '本次自测尚未交卷。切换题库会保留草稿，可以随时回来继续。',
      '保留并切换',
    ))
  )
    return
  const id = (await db.settings.get('lastSessionId:' + b.id))?.value
  const last = id && (await db.sessions.get(id))
  if (last && last.status !== 'abandoned') {
    if (!auto) {
      const choice = await show<string>(titleOf(b), (close) => (
        <>
          <p className="explain">
            上次{last.mode === 'exam' ? '自测' : '练习'} · 第 {last.cursor + 1} / {last.items.length} 题 ·{' '}
            {statusName[last.status]}
          </p>
          <div className="actions">
            <button className="btn" onClick={() => close('new')}>
              另开练习
            </button>
            <button className="btn primary" onClick={() => close('resume')}>
              {last.status === 'completed' ? '回看上次' : '继续上次'}
            </button>
          </div>
        </>
      ))
      if (!choice) return
      if (choice === 'new')
        return createRound(
          b.id,
          'practice',
          'all',
          (await bankQuestions(b.id)).map((q) => q.key),
        )
    }
    await load(last)
  } else
    await createRound(
      b.id,
      'practice',
      'all',
      (await bankQuestions(b.id)).map((q) => q.key),
    )
  set({ ready: true })
}

const statusName = { active: '进行中', awaitingSelf: '待自评', completed: '已结束', abandoned: '已放弃' }
export type Range = Session['source']
export interface Context {
  bank: BankRecord
  qs: QuestionItem[]
  ps: Map<string, QuestionProgress>
  counts: ReturnType<typeof stats>
  s: Session
  exam: boolean
}
export function current(ctx: Context) {
  const { s, qs, ps } = ctx
  const item = s.items[s.cursor]
  const q = qs.find((q) => q.key === item.questionKey)!
  const p = ps.get(q.key)!
  return { q, p, item }
}

function RoundForm({
  ctx,
  initial,
  close,
}: {
  ctx: Context
  initial: PracticeMode
  close: (r?: { source: Range; qs: QuestionItem[]; shuffle: boolean }) => void
}) {
  const { qs, ps, counts: c } = ctx
  const [source, pick] = useState<Range>('all')
  const [shuffle, random] = useState(false)
  const [types, choose] = useState<string[]>([])
  const options = {
    all: qs,
    unseen: qs.filter((q) => ps.get(q.key)?.lastResult === 'unseen'),
    mistakes: c.pending,
    today: c.today,
    favorites: c.favorites,
    custom: qs.filter((q) => types.includes(q.type)),
  }
  return (
    <>
      <h3>出题范围</h3>
      <div className="twos">
        {(Object.keys(rangeText) as Range[]).map((k) => (
          <button key={k} className={'btn ' + (source === k ? 'selected' : '')} onClick={() => pick(k)}>
            {rangeText[k]} · {options[k].length}
          </button>
        ))}
      </div>
      {source === 'custom' && (
        <div className="row wrap">
          {[...new Set(qs.map((q) => q.type))].map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={types.includes(k)}
                onChange={(e) => choose(e.target.checked ? [...types, k] : types.filter((t) => t !== k))}
              />
              {typeText[k]}
            </label>
          ))}
        </div>
      )}
      <label>
        <input type="checkbox" checked={shuffle} onChange={(e) => random(e.target.checked)} />
        随机出题
      </label>
      <p className="muted">
        {initial === 'exam' ? '交卷前隐藏原卷、解析和判分，允许修改答案。' : '提交后显示判分和解析。'}
        当前轮次可从「练习记录」继续。
      </p>
      <div className="actions">
        <button className="btn" onClick={() => close()}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={!options[source].length}
          onClick={() => close({ source, qs: options[source], shuffle })}
        >
          开始{initial === 'exam' ? '自测' : '练习'} · {options[source].length} 题
        </button>
      </div>
    </>
  )
}
export async function newRound(
  ctx: Context,
  mode: PracticeMode = 'practice',
  source?: Range,
  selected?: QuestionItem[],
  index?: number,
) {
  let shuffle = false
  if (!source || !selected) {
    const choice = await show<{ source: Range; qs: QuestionItem[]; shuffle: boolean }>(
      mode === 'exam' ? '新建自测' : '新建练习',
      (close) => <RoundForm ctx={ctx} initial={mode} close={close} />,
    )
    if (!choice) return
    source = choice.source
    selected = choice.qs
    shuffle = choice.shuffle
  } else if (!selected.length) return notify('当前范围没有题目')
  else if (
    !(await confirmAction(
      '开始' + rangeText[source],
      '共 ' + selected.length + ' 题。当前轮次会保留，可从练习记录继续。',
      '开始练习',
    ))
  )
    return
  if (
    ctx.exam &&
    !(await confirmAction('保留未交卷的自测？', '将保留本轮答题进度，之后可从练习记录返回。', '保留并新开'))
  )
    return
  if (mode === 'exam') {
    const missing = selected.filter((q) => blocked(q, ctx.bank))
    if (missing.length) {
      if (missing.length === selected.length) return notify('全部题目缺少关键图片，请先从 ZIP 补图。', true)
      if (
        !(await confirmAction(
          '部分题目缺图',
          '第 ' +
            missing.map((q) => q.index).join('、') +
            ' 题缺少关键图片。可取消后补图，或从本次自测中移除。',
          '移除并继续',
        ))
      )
        return
      selected = selected.filter((q) => !missing.includes(q))
    }
  }
  await createRound(
    ctx.bank.id,
    mode,
    source,
    selected.map((q) => q.key),
    shuffle,
  )
  if (index !== undefined) await act({ type: 'go', cursor: index })
}
export async function history(ctx: Context) {
  await flush()
  const rows = (await db.sessions.where('bankId').equals(ctx.bank.id).reverse().sortBy('updatedAt')).filter(
    (s) => s.status !== 'abandoned',
  )
  const picked = await show<Session>('练习记录', (close) => (
    <div className="stack">
      {rows.map((s) => (
        <button
          key={s.id}
          className={'record ' + (s.id === ctx.s.id ? 'selected' : '')}
          onClick={() => close(s)}
        >
          <strong>
            {s.mode === 'exam' ? '自测' : '练习'} · {rangeText[s.source]} · {s.items.length} 题
          </strong>
          <span>{statusName[s.status]}</span>
          <small>
            {new Date(s.updatedAt).toLocaleString()} {s.id === ctx.s.id ? ' · 当前轮次' : ''}
          </small>
        </button>
      ))}
    </div>
  ))
  if (picked) {
    if (
      ctx.exam &&
      picked.id !== ctx.s.id &&
      !(await confirmAction('暂离自测', '未交卷的自测将保留在练习记录中。', '保留并切换'))
    )
      return
    await load(picked)
    if (picked.status === 'completed') await results(picked)
  }
}
export async function finish(ctx: Context) {
  await flush()
  const s = state().session!
  if (s.status !== 'active') return results(s)
  const n = s.items.filter((i) =>
    ctx.exam ? !answered(i.answer) : !['graded', 'pendingSelf'].includes(i.state),
  ).length
  const action = ctx.exam ? '交卷' : '结束练习'
  const ok = await show<string>('确认' + action, (close) => (
    <>
      <p className="explain">
        本轮共 {s.items.length} 题，{n} 题未{ctx.exam ? '答' : '提交'}。
        {ctx.exam ? '未答题计零分，交卷后不能再修改。' : '未提交的草稿不计入成绩。'}
      </p>
      <div className="actions">
        {ctx.exam && (
          <button className="text-danger mr-auto" onClick={() => close('abandon')}>
            放弃自测
          </button>
        )}
        <button className="btn" onClick={() => close()}>
          继续答题
        </button>
        <button className="btn primary" onClick={() => close('finish')}>
          确认{action}
        </button>
      </div>
    </>
  ))
  if (ok === 'finish') await act({ type: 'finish' })
  if (
    ok === 'abandon' &&
    (await confirmAction('放弃自测？', '本轮草稿不再保留为可继续的自测，不计入练习历史。', '确认放弃', true))
  ) {
    await act({ type: 'abandon' })
    await createRound(
      ctx.bank.id,
      'practice',
      'all',
      ctx.qs.map((q) => q.key),
    )
  }
}
async function results(s: Session) {
  const qs = await bankQuestions(s.bankId)
  const c = stats(
    qs,
    await db.progress.where('bankId').equals(s.bankId).toArray(),
    undefined,
    state().includePartial,
  )
  const r = sessionResult(s, qs, await db.attempts.where('sessionId').equals(s.id).toArray())
  const keys = await show<string[]>(s.mode === 'exam' ? '自测结果' : '本轮练习结果', (close) => (
    <>
      <div className="summary">
        <strong>
          {r.score === null ? Math.round((100 * r.correct) / r.total) + '%' : r.score + ' / ' + r.maxScore}
        </strong>
        <div>{r.score === null ? '全对题数占比' : '本地估算分'}</div>
      </div>
      <p>
        共 {r.total} 题　答对 {r.correct}　半对 {r.partial}　答错 {r.wrong}　未答 {r.omitted}
      </p>
      <p className="muted">
        自动判分 {r.auto.total} 题，答对 {r.auto.correct}，半对 {r.auto.partial}，答错 {r.auto.wrong}，未答{' '}
        {r.auto.omitted}。
      </p>
      {r.pending ? (
        <button
          className="btn primary"
          onClick={() => {
            close()
            void act({ type: 'go', cursor: s.items.findIndex((i) => i.state === 'pendingSelf') })
          }}
        >
          继续自评 · {r.pending} 题
        </button>
      ) : (
        <>
          <small>
            {r.score === null
              ? '部分题目未标明满分，不估算总分。'
              : '按逐空命中比例计算部分分，自评部分掌握按一半分值计。'}
          </small>
          <div className="actions wrap">
            {!!r.wrong && (
              <button className="btn" onClick={() => close(r.wrongKeys)}>
                重练本轮错题 · {r.wrong}
              </button>
            )}
            {!!r.partial && (
              <button className="btn" onClick={() => close([...r.wrongKeys, ...r.partialKeys])}>
                重练错题和半对题
              </button>
            )}
            {!!c.pending.length && (
              <button className="btn" onClick={() => close(c.pending.map((q) => q.key))}>
                再练剩余 · {c.pending.length}
              </button>
            )}
            <button className="btn primary" onClick={() => close()}>
              回看答卷
            </button>
          </div>
        </>
      )}
    </>
  ))
  if (keys) await createRound(s.bankId, 'practice', 'mistakes', keys)
}
