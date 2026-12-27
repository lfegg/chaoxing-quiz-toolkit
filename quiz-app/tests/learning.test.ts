import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bundle, QuestionItem, Session } from '../src/shared/types'
import {
  advanceProgress,
  answered,
  grade,
  initialProgress,
  isMistake,
  isPending,
  localDay,
  sessionResult,
  stats,
} from '../src/shared/learning'
import {
  db,
  deleteBank,
  deleteCategory,
  editProgress,
  importBundle,
  initDB,
  inspectBundle,
  startSession,
  updateSession,
} from '../src/renderer/db/database'

const rules = { ignoreCase: false, ignoreSpaces: false }
const imagePath = 'assets/1.png'

function fixture(): Bundle {
  const id = crypto.randomUUID()
  function question(index: number, fields: Partial<QuestionItem>): QuestionItem {
    return {
      key: `${id}::${index}`,
      bankId: id,
      index,
      type: 'judge',
      stem: '合成题目',
      options: [
        { key: 'A', text: '错' },
        { key: 'B', text: '对' },
      ],
      correctAnswer: 'A',
      grading: { kind: 'choice', keys: ['A'] },
      analysis: null,
      maxScore: 10,
      originScore: null,
      originUserAnswer: '',
      originIsCorrect: null,
      assetPaths: [],
      criticalAssets: [],
      warnings: [],
      ...fields,
    }
  }
  const questions = [
    question(1, { originIsCorrect: false, originUserAnswer: 'B' }),
    question(2, {
      type: 'multi',
      correctAnswer: ['A', 'C'],
      originUserAnswer: [],
      options: ['A', 'B', 'C'].map((key) => ({ key, text: key })),
      grading: { kind: 'choice', keys: ['A', 'C'] },
    }),
    question(3, {
      type: 'fill',
      options: [],
      correctAnswer: ['MB;兆字节', 'a b'],
      originUserAnswer: ['', ''],
      grading: { kind: 'fill', alternatives: [['MB', '兆字节'], ['a b']] },
    }),
    question(4, { type: 'short', options: [], grading: { kind: 'self', reason: '自评题' } }),
  ]
  return {
    bank: {
      id,
      title: '合成题库',
      courseTitle: '合成课程',
      sourceKind: 'work',
      sourceRef: { paperId: '123', courseId: '42' },
      categoryId: 'work',
      fingerprintVersion: 1,
      contentHash: 'content',
      originHash: 'origin',
      gradingOptions: rules,
      sortOrder: 0,
      tags: [],
      pinned: false,
      favorite: false,
      importedAt: 1,
      updatedAt: 1,
      sourceFileName: 'test.json',
      questionCount: 4,
      warnings: [],
      missingAssets: [],
    },
    original: { bankId: id, rawHash: 'raw', rawJson: new Blob(['original']) },
    assets: [],
    questions,
  }
}

describe('判分与复习', () => {
  const { questions: qs } = fixture()
  const [judge, multi, fill, essay] = qs

  it('判断按原选项键，多选比较集合并列出错选和漏选', () => {
    expect(grade(judge, 'A', rules)?.result).toBe('correct')
    expect(grade(multi, ['C', 'A'], rules)?.result).toBe('correct')
    expect(grade(multi, ['C', 'B'], rules)).toMatchObject({ result: 'wrong', missed: ['A'], extra: ['B'] })
    expect(grade(multi, ['A', 'C', 'A'], rules)?.result).toBe('wrong')
    expect(grade(essay, 'A', rules)).toBeNull()
    expect(answered(['', '  '])).toBe(false)
    expect(answered(['', '0'])).toBe(true)
  })

  it('填空逐项比较，默认大小写及内部空格敏感，保留空位并支持 NFC', () => {
    expect(grade(fill, ['Mb', 'ab'], rules)?.result).toBe('wrong')
    expect(grade(fill, ['兆字节 ', ''], rules)).toMatchObject({ result: 'partial', blanks: [true, false] })
    expect(grade(fill, ['Mb', 'ab'], { ignoreCase: true, ignoreSpaces: true })?.result).toBe('correct')
    const accented = { ...fill, grading: { kind: 'fill' as const, alternatives: [['é']] } }
    expect(grade(accented, ['e\u0301'], rules)?.result).toBe('correct')
  })

  it('原卷、手动和练习错误去重，错错对对退出待练，再错时恢复', () => {
    const p = { ...initialProgress(judge), manual: 'include' as const, everAddedManually: true }
    let progress = initialProgress(judge)
    expect(progress.lastResult).toBe('unseen')
    const now = new Date(2026, 11, 31, 23, 59).valueOf()
    expect(localDay(now)).toBe('2026-12-31')
    const counts = (['wrong', 'wrong', 'correct', 'correct'] as const).map((result, i) => {
      progress = advanceProgress(judge, i ? progress : p, result, 'A', now)
      const s = stats([judge], [progress], localDay(now))
      if (i === 2) {
        expect(s.nextDue).toBe('2027-01-01')
        expect(s.today).toHaveLength(0)
        expect(stats([judge], [progress], '2027-01-02').today).toEqual([judge])
      }
      return s.pending.length
    })
    expect(counts).toEqual([1, 1, 1, 0])
    expect(progress).toMatchObject({ mastered: true, wrongCount: 2, currentStreak: 2, dueOn: null })
    expect(isMistake(judge, progress)).toBe(true)
    expect(isPending(judge, progress)).toBe(false)
    progress = advanceProgress(judge, progress, 'wrong', 'B', now)
    expect(progress).toMatchObject({ mastered: false, wrongCount: 3, dueOn: '2026-12-31' })
  })

  it('半对筛选仅改变显示，今日复习依到期日、错次、题号稳定排序', () => {
    const ps = qs.map((q) => initialProgress(q))
    ps[1] = advanceProgress(multi, ps[1], 'wrong', ['C'])
    ps[2] = advanceProgress(fill, ps[2], 'partial', ['', 'a b'])
    ps[3] = advanceProgress(essay, ps[3], 'correct', '手写')
    ps[2].dueOn = '2020-01-01'
    const s = stats(qs, ps)
    expect(s.today.map((q) => q.index)).toEqual([3, 2, 1])
    expect([s.correct, s.partial, s.wrong, s.unseen, s.done]).toEqual([1, 1, 1, 1, 3])
    expect(s.accuracy).toBeCloseTo(100 / 3)
    expect(stats(qs, ps, localDay(), false).pending).toEqual([judge, multi])
    expect(advanceProgress(fill, ps[2], 'correct', ['MB', 'a b']).dueOn).not.toBeNull()
    expect(ps[3].dueOn).toBeNull()
  })
})

describe('事务、恢复与实例隔离', () => {
  let bundle: Bundle
  let id: string
  let keys: string[]
  beforeEach(async () => {
    await initDB()
    bundle = fixture()
    id = bundle.bank.id
    keys = bundle.questions.map((q) => q.key)
  })
  afterEach(async () => {
    await db.delete()
  })

  it('补图保留原始文件、笔记、会话，拒绝同路径图片、原卷及来源冲突', async () => {
    bundle.bank.missingAssets = [imagePath]
    bundle.questions[0].criticalAssets = [imagePath]
    await importBundle(bundle)
    const session = await startSession(id, 'practice', 'all', keys)
    await expect(startSession(id, 'exam', 'all', keys)).rejects.toThrow(/图片/)
    const draft = await updateSession(session, { type: 'answer', answer: 'B' })
    await expect(updateSession(draft, { type: 'submit' })).rejects.toThrow(/图片/)
    await editProgress(keys[0], { note: '笔记', isFavorite: true })
    const fixed = fixture()
    fixed.original.rawJson = new Blob(['new'])
    fixed.assets.push({
      bankId: fixed.bank.id,
      relativePath: imagePath,
      blob: new Blob(['image']),
      hash: 'one',
    })
    expect((await inspectBundle(fixed))[0].fillable).toBe(1)
    await importBundle(fixed, 'fill', id)
    expect((await db.banks.get(id))?.missingAssets).toEqual([])
    expect(await (await db.originals.get(id))?.rawJson.text()).toBe('original')
    expect((await db.progress.get(keys[0]))?.note).toBe('笔记')
    expect((await db.sessions.get(session.id))?.items[0].answer).toBe('B')
    await updateSession(draft, { type: 'submit' })
    fixed.assets[0].hash = 'two'
    expect((await inspectBundle(fixed))[0].reason).toMatch(/图片/)
    await expect(importBundle(fixed, 'fill', id)).rejects.toThrow()
    fixed.assets = []
    fixed.bank.originHash = 'other'
    expect((await inspectBundle(fixed))[0].reason).toMatch(/原卷/)
    fixed.bank.originHash = 'origin'
    fixed.bank.sourceRef = { paperId: 'other' }
    expect((await inspectBundle(fixed))[0].reason).toMatch(/来源/)
  })

  it('同一内容并发导入仅成功一次，另存副本和级联删除互不影响', async () => {
    const attempts = await Promise.allSettled([importBundle(bundle), importBundle(fixture())])
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1)
    const first = (await db.banks.toArray())[0]
    const copy = await importBundle(bundle, 'copy')
    expect(copy.id).not.toBe(first.id)
    await db.banks.update(copy.id, { categoryId: 'exam' })
    await deleteCategory('exam')
    expect((await db.banks.get(copy.id))?.categoryId).toBe('manual')
    const session = await startSession(copy.id, 'practice', 'all', [copy.id + '::1'])
    await db.settings.put({ key: 'shuffle:' + session.id, value: 'yes' })
    await deleteCategory('work', true)
    expect(await db.banks.get(first.id)).toBeUndefined()
    expect(await db.questions.count()).toBe(4)
    expect(await db.sessions.get(session.id)).toBeDefined()
    expect(await db.settings.get('shuffle:' + session.id)).toBeDefined()
    await deleteBank(copy.id)
    expect(await db.settings.count()).toBe(0)
    expect(await db.originals.count()).toBe(0)
    expect(await db.progress.count()).toBe(0)
    expect(await db.sessions.count()).toBe(0)
  })

  it('单份题库写入失败不留下图片、存档或部分题目，允许重试', async () => {
    bundle.assets.push({ bankId: id, relativePath: imagePath, blob: new Blob(['image']), hash: 'one' })
    const abort = () => {
      throw new DOMException('空间不足', 'QuotaExceededError')
    }
    db.progress.hook('creating', abort)
    try {
      await expect(importBundle(bundle)).rejects.toThrow()
    } finally {
      db.progress.hook('creating').unsubscribe(abort)
    }
    for (const table of [db.banks, db.originals, db.assetBlobs, db.questions, db.progress]) {
      expect(await table.count()).toBe(0)
    }
    await importBundle(bundle)
    expect(await db.progress.count()).toBe(4)
  })

  it('手动加入、掌握、移出均保留历史，重新做错会恢复排期', async () => {
    await importBundle(bundle)
    const key = keys[2]
    expect(await editProgress(key, { manual: 'include', note: '记得复习' })).toMatchObject({
      everAddedManually: true,
      dueOn: localDay(),
      attemptCount: 0,
    })
    expect(await editProgress(key, { manual: 'master' })).toMatchObject({ mastered: true, dueOn: null })
    expect(await editProgress(key, { manual: 'unmaster' })).toMatchObject({
      mastered: false,
      dueOn: localDay(),
    })
    await editProgress(key, { manual: 'exclude' })
    let s = await startSession(id, 'practice', 'custom', [key])
    s = await updateSession(s, { type: 'answer', answer: ['MB', 'ab'] })
    await updateSession(s, { type: 'submit' })
    expect(await db.progress.get(key)).toMatchObject({
      note: '记得复习',
      dueOn: localDay(),
      manual: 'auto',
      everAddedManually: true,
      wrongCount: 0,
      partialCount: 1,
    })
  })

  it('练习只记录每次提交一次，重做后保留历史且按当前尝试汇总', async () => {
    await importBundle(bundle)
    let s = await startSession(id, 'practice', 'all', keys)
    await expect(updateSession(s, { type: 'submit' })).rejects.toThrow()
    const old = s
    s = await updateSession(s, { type: 'answer', answer: 'B' })
    await expect(updateSession(old, { type: 'go', cursor: 2 })).rejects.toThrow(/重新加载/)
    ;[s] = await Promise.all([updateSession(s, { type: 'submit' }), updateSession(s, { type: 'submit' })])
    expect(await db.attempts.count()).toBe(1)
    await editProgress(keys[0], { manual: 'exclude' })
    const redo = await updateSession(s, { type: 'redo' })
    expect(redo.items[0].attemptId).not.toBe(s.items[0].attemptId)
    await expect(updateSession(s, { type: 'submit' })).rejects.toThrow(/重新加载/)
    s = await updateSession(redo, { type: 'answer', answer: 'A' })
    s = await updateSession(s, { type: 'submit' })
    expect(await db.progress.get(keys[0])).toMatchObject({ manual: 'exclude', dueOn: null, attemptCount: 2 })
    s = await updateSession(s, { type: 'finish' })
    expect(sessionResult(s, bundle.questions, await db.attempts.toArray())).toMatchObject({
      correct: 1,
      wrong: 0,
      omitted: 3,
      wrongKeys: [],
    })
    expect(await db.attempts.count()).toBe(2)
  })

  it('练习显示参考答案、关闭重开后再自评，重复提交同一次自评不累计', async () => {
    await importBundle(bundle)
    let s = await startSession(id, 'practice', 'custom', [keys[3], keys[1]])
    s = await updateSession(s, { type: 'submit' })
    expect(s.items[0].state).toBe('pendingSelf')
    expect(await db.attempts.count()).toBe(0)
    s = await updateSession(s, { type: 'go', cursor: 1 })
    s = await updateSession(s, { type: 'finish' })
    db.close()
    await initDB()
    const idFromSettings = (await db.settings.get('lastSessionId:' + id))!.value
    const restored = (await db.sessions.get(idFromSettings))!
    expect(restored).toMatchObject({ id: s.id, cursor: 0, status: 'awaitingSelf' })
    const completed = await updateSession(restored, { type: 'self', result: 'wrong' })
    expect(await updateSession(restored, { type: 'self', result: 'correct' })).toEqual(completed)
    expect(await db.attempts.toArray()).toMatchObject([{ result: 'wrong', gradedBy: 'self' }])
    expect(await db.progress.get(keys[3])).toMatchObject({ attemptCount: 1, wrongCount: 1 })
  })

  it('自测刷新保留快照和疑问，交卷前禁判，交卷后恢复自评与估算分', async () => {
    await importBundle(bundle)
    let s = await startSession(id, 'exam', 'all', keys, true)
    await db.banks.update(id, { gradingOptions: { ignoreSpaces: true, ignoreCase: true } })
    const answers = ['A', null, ['MB', 'ab'], '草稿']
    for (const [cursor, item] of s.items.entries()) {
      s = await updateSession(s, { type: 'go', cursor })
      const answer = answers[keys.indexOf(item.questionKey)]
      if (answer !== null) s = await updateSession(s, { type: 'answer', answer })
    }
    s = await updateSession(s, { type: 'flag' })
    await expect(updateSession(s, { type: 'submit' })).rejects.toThrow()
    expect(await db.attempts.count()).toBe(0)
    db.close()
    await initDB()
    expect(await db.sessions.get(s.id)).toEqual(s)
    const results = await Promise.all([
      updateSession(s, { type: 'finish' }),
      updateSession(s, { type: 'finish' }),
    ])
    expect(results[0]).toEqual(results[1])
    s = results[0]
    expect(s.status).toBe('awaitingSelf')
    expect(s.items[s.cursor].questionKey).toBe(keys[3])
    expect(await db.attempts.count()).toBe(2)
    expect(sessionResult(s, bundle.questions, await db.attempts.toArray())).toMatchObject({
      pending: 1,
      omitted: 1,
      score: null,
      auto: { correct: 1, partial: 1, wrong: 0, omitted: 1, total: 3 },
    })
    await expect(updateSession(s, { type: 'answer', answer: '修改' })).rejects.toThrow()
    s = await updateSession(s, { type: 'self', result: 'partial' })
    expect(s.status).toBe('completed')
    const attempts = await db.attempts.toArray()
    expect(sessionResult(s, bundle.questions, attempts)).toMatchObject({
      score: 20,
      maxScore: 40,
      pending: 0,
    })
    bundle.questions[1].maxScore = null
    expect(sessionResult(s, bundle.questions, attempts).score).toBeNull()
    expect((await db.progress.get(keys[1]))?.attemptCount).toBe(0)
  })

  it('交卷写入异常整体回滚，放弃无需清空历史', async () => {
    await importBundle(bundle)
    let s: Session = await startSession(id, 'exam', 'all', keys)
    s = await updateSession(s, { type: 'answer', answer: 'A' })
    const abort = () => {
      throw new Error('模拟写入失败')
    }
    db.progress.hook('updating', abort)
    try {
      await expect(updateSession(s, { type: 'finish' })).rejects.toThrow()
    } finally {
      db.progress.hook('updating').unsubscribe(abort)
    }
    expect(await db.attempts.count()).toBe(0)
    expect(await db.sessions.get(s.id)).toEqual(s)
    expect((await updateSession(s, { type: 'abandon' })).status).toBe('abandoned')
  })
})
