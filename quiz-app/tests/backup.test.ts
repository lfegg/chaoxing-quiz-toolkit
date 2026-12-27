import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { createBackup, previewBackup, restoreBackup } from '../src/shared/backup'
import { hashBlob, parseFiles } from '../src/shared/importer'
import {
  db,
  editProgress,
  importBundle,
  initDB,
  startSession,
  updateSession,
} from '../src/renderer/db/database'

const imagePath = 'assets/图.svg'
const testNote = '自编笔记'
const sourceStem = '未公开的合成题干'
const key = (id: string, index = 1) => id + '::' + index

async function sample({ image = 'red', user = 'B', option = '甲', source = 1 } = {}) {
  const raw = {
    meta: {
      schema_version: '1.1.0',
      chapter_title: '合成课程测验',
      total_questions: 2,
      source_url: 'https://example.invalid/exam/?paperId=' + source,
    },
    questions: [
      {
        index: 1,
        type: 'single',
        stem: sourceStem + '\n\n![](' + imagePath + ')',
        correct_answer: 'A',
        user_answer: user,
        is_correct: false,
        options: [
          { key: 'A', text: option },
          { key: 'B', text: '乙' },
        ],
      },
      {
        index: 2,
        type: 'short',
        stem: '合成简答',
        correct_answer: '合成参考答案',
        user_answer: '',
        options: [],
        analysis: '![图](assets/missing.png)',
      },
    ],
  }
  const json = new Blob(['\n ', JSON.stringify(raw, null, 2), '\n'])
  const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><rect fill="' + image + '"/></svg>'])
  const files = [{ relativePath: 'test.json', sourceId: 'test', readBlob: async () => json }]
  if (image) files.push({ relativePath: imagePath, sourceId: 'test', readBlob: async () => svg })
  const result = await parseFiles(files)
  expect(result.errors).toEqual([])
  return result.bundles[0]
}

async function practice() {
  const bundle = await sample()
  const { id } = await importBundle(bundle)
  const categoryId = crypto.randomUUID()
  await db.categories.add({ id: categoryId, name: '测试分类', sortOrder: 10, collapsed: true })
  await db.banks.update(id, { categoryId, customTitle: '新名', pinned: true, tags: ['甲'] })
  await editProgress(key(id), { note: testNote, isFavorite: true })
  let round = await startSession(id, 'practice', 'all', [key(id), key(id, 2)])
  round = await updateSession(round, { type: 'answer', answer: 'B' })
  round = await updateSession(round, { type: 'submit' })
  round = await updateSession(round, { type: 'redo' })
  round = await updateSession(round, { type: 'answer', answer: 'A' })
  round = await updateSession(round, { type: 'submit' })
  round = await updateSession(round, { type: 'go', cursor: 1 })
  round = await updateSession(round, { type: 'answer', answer: '草稿' })
  return { bundle, round, id, categoryId }
}

async function reset() {
  await db.delete()
  await initDB()
}

beforeEach(initDB)
afterEach(async () => {
  await db.delete()
})

describe('备份与迁移', () => {
  it('完整包恢复原始字节、图片、缺图、分类和重做历史，重写所有关联键，保留最近草稿', async () => {
    const { bundle, round, id, categoryId } = await practice()
    await db.settings.put({ key: 'shuffle:' + round.id, value: 'yes' })
    const dueOn = (await db.progress.get(key(id)))!.dueOn
    const full = await createBackup(true)
    await reset()
    const plan = await previewBackup(full)
    const concurrent = await previewBackup(full)
    expect(plan.entries[0]).toMatchObject({ action: 'copy', attempts: 2, questions: 2 })
    expect(await restoreBackup(plan)).toEqual({ added: 1, replaced: 0, skipped: 0 })
    await expect(restoreBackup(concurrent)).rejects.toThrow('已变更')
    const target = (await db.banks.toArray())[0]
    expect(target).toMatchObject({
      categoryId,
      pinned: true,
      tags: ['甲'],
      missingAssets: ['assets/missing.png'],
    })
    expect(target.id).not.toBe(id)
    expect((await db.categories.get(categoryId))?.name).toBe('测试分类')
    expect((await db.settings.get('lastActiveBankId'))?.value).toBe(target.id)
    const raw = await db.originals.get(target.id)
    expect(await raw!.rawJson.text()).toBe(await bundle.original.rawJson.text())
    const image = await db.assetBlobs.get([target.id, imagePath])
    expect(await image!.blob.text()).toBe(await bundle.assets[0].blob.text())
    expect(await db.progress.get(key(target.id))).toMatchObject({
      note: testNote,
      isFavorite: true,
      attemptCount: 2,
      wrongCount: 1,
      dueOn,
    })
    const last = (await db.settings.get('lastSessionId:' + target.id))!.value
    expect(last).not.toBe(round.id)
    expect((await db.settings.get('shuffle:' + last))?.value).toBe('yes')
    const resumed = (await db.sessions.get(last))!
    expect(resumed.items[0].attemptId).not.toBe(round.items[0].attemptId)
    expect(resumed.items[1]).toMatchObject({ questionKey: key(target.id, 2), answer: '草稿', state: 'draft' })
    const current = await db.attempts.get(resumed.items[0].attemptId)
    expect(current).toMatchObject({ result: 'correct', questionKey: key(target.id), sessionId: last })
    expect((await updateSession(resumed, { type: 'submit' })).items[1].state).toBe('pendingSelf')
    expect(await restoreBackup(await previewBackup(full))).toEqual({ added: 0, replaced: 0, skipped: 1 })
    expect(await db.attempts.count()).toBe(2)
  })

  it('进度 JSON 不含原题和图片，无匹配不可恢复，跨设备明确选择后替换且重复恢复不累加', async () => {
    const { id } = await practice()
    const file = await createBackup(false)
    expect(await file.text()).not.toContain(sourceStem)
    expect(await file.text()).not.toContain('example.invalid')
    expect(await file.text()).not.toContain('<svg')
    await reset()
    const empty = await previewBackup(file)
    expect(empty.entries[0].targets).toHaveLength(0)
    await expect(restoreBackup(empty, { [id]: 'copy' })).rejects.toThrow('不兼容')
    const target = await importBundle(await sample())
    await editProgress(key(target.id), { note: '保留' })
    const skip = await previewBackup(file)
    expect(skip.entries[0].action).toBe('skip')
    await restoreBackup(skip)
    expect((await db.progress.get(key(target.id)))!.note).toBe('保留')
    for (let i = 0; i < 2; i++) {
      const result = await restoreBackup(await previewBackup(file), { [id]: target.id })
      expect(result.replaced).toBe(1)
      expect(await db.attempts.count()).toBe(2)
      expect((await db.progress.get(key(target.id)))!.note).toBe(testNote)
    }
  })

  it('同名不同卷、原卷作答不同、来源不同或同路径不同图片不匹配，允许为副本显式选目标', async () => {
    const { id } = await practice()
    const file = await createBackup(false)
    const copy = await importBundle(await sample(), 'copy')
    for (const change of [
      { user: 'A' },
      { option: '丙' },
      { image: 'green' },
      { source: 2 },
      { image: '' },
    ]) {
      await importBundle(await sample(change), 'copy')
    }
    const plan = await previewBackup(file)
    expect(plan.entries[0].targets.map((t) => t.id)).toEqual([id, copy.id])
    expect(plan.entries[0].reason).toContain('多个兼容实例')
    await restoreBackup(plan, { [id]: copy.id })
    expect(await db.attempts.count()).toBe(4)
    expect((await db.progress.get(key(copy.id)))!.note).toBe(testNote)
  })

  it('完整包在明确替换进度时补齐图片，保留目标原始文件', async () => {
    const { id } = await practice()
    const file = await createBackup(true)
    await reset()
    const target = await importBundle(await sample({ image: '' }))
    const before = await db.originals.get(target.id)
    expect(target.missingAssets).toContain(imagePath)
    await restoreBackup(await previewBackup(file), { [id]: target.id })
    expect((await db.banks.get(target.id))!.missingAssets).toEqual(['assets/missing.png'])
    expect((await db.originals.get(target.id))!.rawHash).toBe(before!.rawHash)
  })

  it('同内容的两份副本在空库还原时独立保存练习和待自评自测，恢复后仍可继续自评', async () => {
    const { bundle } = await practice()
    const copy = await importBundle(bundle, 'copy')
    let exam = await startSession(copy.id, 'exam', 'all', [key(copy.id, 2), key(copy.id)])
    exam = await updateSession(exam, { type: 'answer', answer: '合成自测草稿' })
    exam = await updateSession(exam, { type: 'flag' })
    exam = await updateSession(exam, { type: 'finish' })
    expect(exam.status).toBe('awaitingSelf')
    const file = await createBackup(true)
    await reset()
    expect((await restoreBackup(await previewBackup(file))).added).toBe(2)
    const active = (await db.settings.get('lastActiveBankId'))!.value
    const last = (await db.settings.get('lastSessionId:' + active))!.value
    const round = (await db.sessions.get(last))!
    expect(round.mode).toBe('exam')
    expect(round.items[0]).toMatchObject({ flagged: true, answer: '合成自测草稿', state: 'pendingSelf' })
    expect(round.items[1].state).toBe('omitted')
    expect((await updateSession(round, { type: 'self', result: 'partial' })).status).toBe('completed')
    expect((await db.progress.get(key(active, 2)))!.partialCount).toBe(1)
    const other = (await db.banks.toArray()).find((b) => b.id !== active)!
    expect((await db.progress.get(key(other.id, 2)))!.attemptCount).toBe(0)
    expect((await db.progress.get(key(other.id)))!.note).toBe(testNote)
  })

  it('拦截已变更目标和多对一覆盖，无部分写入', async () => {
    const { id } = await practice()
    const other = await importBundle(await sample(), 'copy')
    const file = await createBackup(false)
    const plan = await previewBackup(file)
    await expect(restoreBackup(plan, { [id]: id, [other.id]: id })).rejects.toThrow('同一目标')
    await editProgress(key(other.id), { note: '刚编辑' })
    await expect(restoreBackup(plan, { [id]: other.id, [other.id]: id })).rejects.toThrow('已变更')
    expect((await db.progress.get(key(other.id)))!.note).toBe('刚编辑')
    expect((await db.progress.get(key(id)))!.note).toBe(testNote)
  })

  it('未通过清单、未知版本、越界路径、题目键重复和无效会话引用即使重新计算摘要也拒绝', async () => {
    await practice()
    const text = await (await createBackup(false)).text()
    await expect(previewBackup(new Blob([text.replace(testNote, '变更')]))).rejects.toThrow('校验失败')
    for (const action of ['version', 'path', 'key', 'session', 'count']) {
      const { data } = JSON.parse(text)
      const row = data.banks[0]
      if (action === 'version') data.version = 100
      if (action === 'path') row.assets[0].relativePath = '../file'
      if (action === 'key') row.progress[0].questionKey = row.progress[1].questionKey
      if (action === 'session') row.attempts[0].sessionId = crypto.randomUUID()
      if (action === 'count') row.progress[0].wrongCount += 1
      const sha256 = await hashBlob(new Blob([JSON.stringify(data)]))
      await expect(previewBackup(new Blob([JSON.stringify({ data, sha256 })]))).rejects.toThrow()
    }
    expect(await db.attempts.count()).toBe(2)
  })

  it('ZIP 缺图、原文被替换、额外文件或非法路径均禁止恢复', async () => {
    const { id } = await practice()
    const bytes = await (await createBackup(true)).arrayBuffer()
    for (const action of ['missing', 'original', 'extra', 'invalid']) {
      const zip = await JSZip.loadAsync(bytes)
      if (action === 'missing') zip.remove('banks/' + id + '/images/' + imagePath)
      if (action === 'original') zip.file('banks/' + id + '/original.json', '{}')
      if (action === 'extra') zip.file('extra.txt', 'unexpected')
      if (action === 'invalid') zip.file('../outside', 'invalid')
      const broken = new Blob([await zip.generateAsync({ type: 'arraybuffer' })])
      await expect(previewBackup(broken)).rejects.toThrow()
    }
    expect(await db.banks.count()).toBe(1)
  })

  it('写入事务发生异常时还原原有笔记与历史', async () => {
    const { id } = await practice()
    const file = await createBackup(false)
    await editProgress(key(id), { note: '保留旧值' })
    const plan = await previewBackup(file)
    const fail = () => {
      throw new Error('模拟配额不足')
    }
    db.attempts.hook('creating', fail)
    try {
      await expect(restoreBackup(plan, { [id]: id })).rejects.toThrow('模拟配额不足')
    } finally {
      db.attempts.hook('creating').unsubscribe(fail)
    }
    expect((await db.progress.get(key(id)))!.note).toBe('保留旧值')
    expect(await db.attempts.count()).toBe(2)
  })
})
