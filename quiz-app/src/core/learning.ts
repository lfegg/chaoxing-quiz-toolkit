import type {
  Answer,
  Attempt,
  BankRecord,
  GradeResult,
  GradingOptions,
  QuestionItem,
  QuestionProgress,
  Session,
} from './types'

/** Use the local calendar rather than UTC or a fixed 24 h interval across DST. */
export function localDay(now = Date.now(), offsetDays = 0): string {
  const date = new Date(now)
  if (offsetDays) date.setDate(date.getDate() + offsetDays)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function answered(answer: Answer | null): boolean {
  return Array.isArray(answer) ? answer.some((value) => value.trim() !== '') : Boolean(answer?.trim())
}

export function blocked(q: QuestionItem, bank: BankRecord): boolean {
  return q.criticalAssets.some((path) => bank.missingAssets.includes(path))
}

export interface Feedback {
  result: GradeResult
  blanks: boolean[]
  missed: string[]
  extra: string[]
}

/** All answer comparisons use the original keys or the parser's explicit alternatives. */
export function grade(q: QuestionItem, answer: Answer, opts: GradingOptions): Feedback | null {
  const rule = q.grading
  if (rule.kind === 'self') return null
  const input = Array.isArray(answer) ? answer : [answer]
  if (rule.kind === 'choice') {
    const missed = rule.keys.filter((key) => !input.includes(key))
    const extra = input.filter((key, i) => !rule.keys.includes(key) || input.indexOf(key) !== i)
    return { result: missed.length || extra.length ? 'wrong' : 'correct', missed, extra, blanks: [] }
  }
  const normalize = (text: string) => {
    let value = text.normalize('NFC').trim()
    if (opts.ignoreSpaces) value = value.replace(/\s+/gu, '')
    if (opts.ignoreCase) value = value.toLowerCase()
    return value
  }
  const blanks = rule.alternatives.map((values, i) => {
    const actual = normalize(input[i] ?? '')
    return actual !== '' && values.some((candidate) => normalize(candidate) === actual)
  })
  const matched = blanks.filter(Boolean).length
  const result = !matched ? 'wrong' : matched === blanks.length ? 'correct' : 'partial'
  return { result, blanks, missed: [], extra: [] }
}

export function initialProgress(q: QuestionItem, now = Date.now()): QuestionProgress {
  return {
    questionKey: q.key,
    bankId: q.bankId,
    attemptCount: 0,
    wrongCount: 0,
    partialCount: 0,
    currentStreak: 0,
    lastResult: 'unseen',
    lastUserAnswer: null,
    lastPracticedAt: null,
    manual: 'auto',
    everAddedManually: false,
    mastered: false,
    dueOn: q.originIsCorrect === false ? localDay(now) : null,
    isFavorite: false,
    note: '',
  }
}

export function isMistake(q: QuestionItem, p: QuestionProgress, includePartial = true): boolean {
  return (
    q.originIsCorrect === false ||
    p.wrongCount > 0 ||
    (includePartial && p.partialCount > 0) ||
    p.everAddedManually
  )
}

export function isPending(q: QuestionItem, p: QuestionProgress, includePartial = true): boolean {
  return !p.mastered && p.manual !== 'exclude' && isMistake(q, p, includePartial)
}

export function advanceProgress(
  q: QuestionItem,
  p: QuestionProgress,
  result: GradeResult,
  answer: Answer,
  now = Date.now(),
): QuestionProgress {
  const next: QuestionProgress = {
    ...p,
    attemptCount: p.attemptCount + 1,
    lastResult: result,
    lastUserAnswer: answer,
    lastPracticedAt: now,
    dueOn: null,
  }
  if (result === 'correct') {
    next.currentStreak++
    // Review scheduling includes partial answers regardless of which filters are visible.
    if (isPending(q, p)) {
      if (next.currentStreak >= 2) next.mastered = true
      else next.dueOn = localDay(now, 1)
    }
  } else {
    if (result === 'wrong') next.wrongCount++
    else next.partialCount++
    next.currentStreak = 0
    next.mastered = false
    if (p.manual === 'exclude') next.manual = 'auto'
    next.dueOn = localDay(now)
  }
  return next
}

export type ProgressChange = {
  note?: string
  isFavorite?: boolean
  manual?: 'include' | 'exclude' | 'master' | 'unmaster'
}

export function changeProgress(
  q: QuestionItem,
  p: QuestionProgress,
  change: ProgressChange,
  now = Date.now(),
): QuestionProgress {
  const next = {
    ...p,
    note: change.note ?? p.note,
    isFavorite: change.isFavorite ?? p.isFavorite,
  }
  switch (change.manual) {
    case 'include':
    case 'unmaster':
      if (change.manual === 'include') {
        next.everAddedManually = true
        next.manual = 'include'
      } else if (next.manual === 'exclude') next.manual = 'auto'
      next.currentStreak = 0
      next.mastered = false
      next.dueOn = isMistake(q, next) ? localDay(now) : null
      break
    case 'exclude':
      next.manual = 'exclude'
      next.dueOn = null
      break
    case 'master':
      next.mastered = true
      next.dueOn = null
      break
  }
  return next
}

export function stats(qs: QuestionItem[], ps: QuestionProgress[], today = localDay(), includePartial = true) {
  const progress = new Map(ps.map((p) => [p.questionKey, p]))
  const counts = { correct: 0, partial: 0, wrong: 0, unseen: 0 }
  const pending: QuestionItem[] = []
  const due: QuestionItem[] = []
  const favorites: QuestionItem[] = []
  let nextDue: string | null = null
  for (const q of qs) {
    const p = progress.get(q.key)
    counts[p?.lastResult ?? 'unseen']++
    if (!p) continue
    if (p.isFavorite) favorites.push(q)
    if (!isPending(q, p, includePartial)) continue
    pending.push(q)
    if (!p.dueOn) continue
    if (p.dueOn <= today) due.push(q)
    else if (!nextDue || p.dueOn < nextDue) nextDue = p.dueOn
  }
  due.sort((a, b) => {
    const pa = progress.get(a.key)!
    const pb = progress.get(b.key)!
    return pa.dueOn!.localeCompare(pb.dueOn!) || pb.wrongCount - pa.wrongCount || a.index - b.index
  })
  const done = qs.length - counts.unseen
  return {
    ...counts,
    done,
    accuracy: done ? (counts.correct * 100) / done : null,
    pending,
    today: due,
    favorites,
    nextDue,
  }
}

/** Only the attempt currently linked from each item contributes to this round. */
export function sessionResult(session: Session, qs: QuestionItem[], attempts: Attempt[]) {
  const questions = new Map(qs.map((q) => [q.key, q]))
  const byId = new Map(attempts.filter((a) => a.sessionId === session.id).map((a) => [a.id, a]))
  const counts = { correct: 0, partial: 0, wrong: 0, omitted: 0, pending: 0, total: session.items.length }
  const auto = { correct: 0, partial: 0, wrong: 0, omitted: 0, total: 0 }
  const wrongKeys: string[] = []
  const partialKeys: string[] = []
  let score = 0
  let maxScore = 0
  let canScore = session.status === 'completed'
  for (const item of session.items) {
    const q = questions.get(item.questionKey)
    const automatic = q && q.grading.kind !== 'self'
    if (automatic) auto.total++
    const points = q?.maxScore ?? 0
    if (points <= 0) canScore = false
    maxScore += points
    if (item.state === 'omitted') {
      counts.omitted++
      if (automatic) auto.omitted++
      continue
    }
    const attempt = byId.get(item.attemptId)
    if (!attempt || item.state !== 'graded' || attempt.questionKey !== item.questionKey) {
      if (item.state === 'pendingSelf') counts.pending++
      canScore = false
      continue
    }
    const { result, matchedBlanks, totalBlanks } = attempt
    counts[result]++
    if (automatic) auto[result]++
    if (result === 'correct') score += points
    else if (result === 'wrong') wrongKeys.push(item.questionKey)
    else {
      partialKeys.push(item.questionKey)
      score += points * (totalBlanks && matchedBlanks != null ? matchedBlanks / totalBlanks : 0.5)
    }
  }
  return {
    ...counts,
    auto,
    wrongKeys,
    partialKeys,
    score: canScore ? Number(score.toFixed(2)) : null,
    maxScore: canScore ? Number(maxScore.toFixed(2)) : null,
  }
}
