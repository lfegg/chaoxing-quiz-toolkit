import { advanceProgress, answered, blocked, grade } from '../../shared/learning'
import type {
  Answer,
  Attempt,
  GradeResult,
  PracticeMode,
  QuestionProgress,
  Session,
  SessionItem,
} from '../../shared/types'
import { db } from './store'

export type SessionAction =
  | { type: 'go'; cursor: number }
  | { type: 'answer'; answer: Answer }
  | { type: 'flag' | 'submit' | 'redo' | 'finish' | 'abandon' }
  | { type: 'self'; result: GradeResult }

function newItem(questionKey: string): SessionItem {
  return { questionKey, attemptId: crypto.randomUUID(), state: 'empty', flagged: false, answer: null }
}

export async function startSession(
  bankId: string,
  mode: PracticeMode,
  source: Session['source'],
  keys: string[],
  shuffle = false,
): Promise<Session> {
  if (!keys.length) throw new Error('当前范围没有可练习的题目')
  if (new Set(keys).size !== keys.length) throw new Error('本轮题目重复')
  return db.transaction('rw', db.banks, db.questions, db.sessions, db.settings, async () => {
    const bank = await db.banks.get(bankId)
    if (!bank) throw new Error('找不到题库，请重新加载')
    const missing: number[] = []
    for (const q of await db.questions.bulkGet(keys)) {
      if (!q || q.bankId !== bankId) throw new Error('本轮包含无效题目，请重新加载')
      if (mode === 'exam' && blocked(q, bank)) missing.push(q.index)
    }
    if (missing.length) throw new Error(`第 ${missing.join('、')} 题缺失关键图片，请先补图或从自测中移除`)
    const items = keys.map(newItem)
    if (shuffle) {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[items[i], items[j]] = [items[j], items[i]]
      }
    }
    const session: Session = {
      id: crypto.randomUUID(),
      bankId,
      mode,
      source,
      items,
      cursor: 0,
      gradingOptions: bank.gradingOptions,
      status: 'active',
      revision: 0,
      updatedAt: Date.now(),
      submittedAt: null,
    }
    await db.sessions.add(session)
    await db.settings.bulkPut([
      { key: 'lastActiveBankId', value: bankId },
      { key: `lastSessionId:${bankId}`, value: session.id },
    ])
    return session
  })
}

/** Called only within the session transaction. Bulk writes keep exam submission atomic. */
async function evaluate(s: Session, items: SessionItem[], now: number, self?: GradeResult) {
  if (!items.length) return
  const bank = await db.banks.get(s.bankId)
  if (!bank) throw new Error('题库已不存在，请重新加载')
  const keys = items.map((i) => i.questionKey)
  const questions = await db.questions.bulkGet(keys)
  const progress = await db.progress.bulkGet(keys)
  const attempts: Attempt[] = []
  const changes: QuestionProgress[] = []
  for (const [i, item] of items.entries()) {
    const q = questions[i]
    const p = progress[i]
    if (!q || !p || q.bankId !== s.bankId || p.bankId !== s.bankId) {
      throw new Error('题目或进度不存在，请重新加载')
    }
    if (blocked(q, bank)) throw new Error(`第 ${q.index} 题缺失关键图片，请补图后再判分`)
    const answer = item.answer ?? ''
    const feedback = grade(q, answer, s.gradingOptions)
    if (!self && !feedback) {
      item.answer = answer
      item.state = 'pendingSelf'
      continue
    }
    if (self && feedback) throw new Error('自动判分题不支持自评')
    if (feedback && !answered(answer)) throw new Error('请先作答')
    const result = self ?? feedback!.result
    const attempt: Attempt = {
      id: item.attemptId,
      bankId: s.bankId,
      questionKey: q.key,
      sessionId: s.id,
      result,
      userAnswer: answer,
      gradedBy: self ? 'self' : 'auto',
      createdAt: now,
    }
    if (feedback?.blanks.length) {
      attempt.totalBlanks = feedback.blanks.length
      attempt.matchedBlanks = feedback.blanks.filter(Boolean).length
    }
    attempts.push(attempt)
    changes.push(advanceProgress(q, p, result, answer, now))
    item.state = 'graded'
  }
  await db.attempts.bulkAdd(attempts)
  await db.progress.bulkPut(changes)
}

function nextSelfOrComplete(s: Session) {
  const cursor = s.items.findIndex((item) => item.state === 'pendingSelf')
  if (cursor === -1) s.status = 'completed'
  else {
    s.status = 'awaitingSelf'
    s.cursor = cursor
  }
}

async function finish(s: Session, now: number) {
  const submitted: SessionItem[] = []
  for (const item of s.items) {
    if (item.state === 'graded' || item.state === 'pendingSelf') continue
    // A practice draft has never been submitted. Only an exam evaluates all drafts together.
    if (s.mode === 'exam' && answered(item.answer)) submitted.push(item)
    else item.state = 'omitted'
  }
  await evaluate(s, submitted, now)
  s.submittedAt = now
  nextSelfOrComplete(s)
}

async function apply(s: Session, action: SessionAction, now: number) {
  const item = s.items[s.cursor]
  if (s.status === 'abandoned') throw new Error('本次自测已放弃')
  if (action.type === 'go') {
    if (!Number.isInteger(action.cursor) || !s.items[action.cursor]) throw new Error('题目不在本轮范围内')
    s.cursor = action.cursor
    return
  }
  if (
    action.type === 'self' &&
    item.state === 'pendingSelf' &&
    (s.status === 'awaitingSelf' || (s.status === 'active' && s.mode === 'practice'))
  ) {
    await evaluate(s, [item], now, action.result)
    if (s.status === 'awaitingSelf') nextSelfOrComplete(s)
    return
  }
  if (s.status !== 'active') throw new Error('本轮已结束，无法更改答案')
  if (action.type === 'finish') return finish(s, now)
  if (action.type === 'answer' && (item.state === 'empty' || item.state === 'draft')) {
    item.answer = action.answer
    item.state = answered(action.answer) ? 'draft' : 'empty'
  } else if (s.mode === 'exam' && action.type === 'flag') {
    item.flagged = !item.flagged
  } else if (s.mode === 'exam' && action.type === 'abandon') {
    s.status = 'abandoned'
  } else if (s.mode === 'practice' && action.type === 'redo') {
    s.items[s.cursor] = newItem(item.questionKey)
  } else if (s.mode === 'practice' && action.type === 'submit') {
    await evaluate(s, [item], now)
  } else throw new Error('当前状态不支持此操作')
}

/** Double clicks are idempotent only for the same attempt, never for a later redo. */
function alreadySubmitted(current: Session, snapshot: Session, action: SessionAction): boolean {
  if (action.type === 'finish') return current.submittedAt !== null
  if (action.type !== 'submit' && action.type !== 'self') return false
  const item = current.items[snapshot.cursor]
  return (
    item?.attemptId === snapshot.items[snapshot.cursor]?.attemptId &&
    (item.state === 'graded' || (action.type === 'submit' && item.state === 'pendingSelf'))
  )
}

export async function updateSession(snapshot: Session, action: SessionAction): Promise<Session> {
  const tables = [db.banks, db.sessions, db.questions, db.progress, db.attempts]
  return db.transaction('rw', tables, async () => {
    // Never persist a caller's entire snapshot: another tab may have submitted it already.
    const current = await db.sessions.get(snapshot.id)
    if (!current) throw new Error('本轮记录已不存在，请重新加载')
    if (alreadySubmitted(current, snapshot, action)) return current
    if (
      snapshot.revision !== current.revision ||
      snapshot.cursor !== current.cursor ||
      snapshot.items[snapshot.cursor]?.attemptId !== current.items[current.cursor].attemptId
    ) {
      throw new Error('另一窗口已更新本轮记录，请重新加载')
    }
    const now = Date.now()
    await apply(current, action, now)
    current.updatedAt = now
    current.revision++
    await db.sessions.put(current)
    return current
  })
}
