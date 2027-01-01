import { describe, expect, it } from 'vitest'
import { parseDocument } from '../../src/core/documentParser'
import { checkRow, makeDocumentFile, updateRow, type Row } from '../../src/core/documentBank'
import { readVerdicts, reviewBatches } from '../../src/core/documentReview'
import { parseFiles } from '../../src/core/importer'
import { chatEndpoint } from '../../src/platform/review'

const base = parseDocument('1. 是否有效？\nA. 是 B. 否\n答案：A').questions[0]
const passed = { id: 1, ok: true, note: '' }
const entries = (count: number) => Array.from({ length: count }, (_, i) => ({ id: i + 1, question: base }))

describe('文档校验', () => {
  it('批次按题数和文本长度切分，提示词不夹带编辑器状态', () => {
    const list = entries(26)
    const batches = reviewBatches(list)
    expect(batches.map((b) => b.ids.length)).toEqual([12, 12, 2])
    expect(batches.flatMap((b) => b.ids)).toEqual(list.map((q) => q.id))
    const extra = { ...base, privateNote: '不要出现在提示里', raw: '题'.repeat(7500) }
    const long = reviewBatches([
      { id: 1, question: extra },
      { id: 3, question: extra },
    ])
    expect(long).toHaveLength(2)
    expect(long[0].prompt).not.toContain(extra.privateNote)
  })
  it('拒绝缺失、重复、错批、未知 id 和自相矛盾的校验报告', () => {
    const batch = reviewBatches(entries(2))[0]
    const data = (results: unknown[], token = batch.token) => JSON.stringify({ batch: token, results })
    const fail = { id: 2, ok: false, note: '原题有误' }
    const valid = data([fail, passed])
    expect(readVerdicts('```json\n' + valid + '\n```', batch)).toEqual([fail, passed])
    for (const invalid of [
      data([passed, fail], 'stale'),
      data([passed]),
      data([passed, passed]),
      data([passed, { ...fail, id: 4 }]),
      data([passed, { ...fail, note: '' }]),
      data([{ ...passed, suggestedAnswer: 'Z' }, fail]),
      'not json',
    ]) {
      expect(() => readVerdicts(invalid, batch)).toThrow()
    }
  })
  it('修改内容清除旧校验，未覆盖或未核实疑点不能直接入库', async () => {
    const q: Row = { ...base, review: { ...passed, ok: false, note: '需核实' } }
    await expect(makeDocumentFile('测试', [q], true)).rejects.toThrow(/核对/)
    const edit = updateRow({ ...q, confirmed: true }, { answer: 'B' })
    expect(edit.review).toBeUndefined()
    expect(edit.confirmed).toBe(false)
    await expect(makeDocumentFile('测试', [edit], true)).rejects.toThrow(/AI/)
    expect(checkRow({ ...edit, answer: 'C' })).toContain('不存在')
    expect(checkRow({ ...edit, type: 'multi', answer: 'AA' })).toContain('重复')
  })
  it('五类题经导出和独立解析后可练习，跳过题目不导致编号错位', async () => {
    const { questions } = parseDocument(
      '1. 单选 A.甲 B.乙\n答案：A\n2. 跳过\n3. 多选 A.甲 B.乙 C.丙 D.丁 E.戊\n答案：BE\n4.【判断题】命题成立。\n答案：错\n5.【填空题】____ 与 ____\n答案：甲|乙\n6.【简答题】理由\n答案：略',
    )
    const rows = questions.map((q, i) => ({ ...q, skipped: i === 1 }))
    const file = await makeDocumentFile('模拟/题', rows, false)
    const parsed = await parseFiles([
      { relativePath: file.name, sourceId: 'test', readBlob: async () => file },
    ])
    expect(parsed.errors).toEqual([])
    const bank = parsed.bundles[0]
    expect(bank.bank.warnings.join()).toContain('5 题未经过 AI')
    expect(bank.questions.map((q) => q.index)).toEqual([1, 2, 3, 4, 5])
    expect(bank.questions.map((q) => q.correctAnswer)).toEqual(['A', ['B', 'E'], 'B', ['甲', '乙'], '略'])
    expect(bank.questions.map((q) => q.originUserAnswer)).toEqual(['', [], '', ['', ''], ''])
    expect(bank.questions.map((q) => q.grading.kind)).toEqual(['choice', 'choice', 'choice', 'fill', 'self'])
  })
  it('接口可用基础地址或完整地址，拒绝非本机明文及凭据参数', () => {
    expect(chatEndpoint('https://example.invalid')).toBe('https://example.invalid/v1/chat/completions')
    expect(chatEndpoint('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434/v1/chat/completions')
    expect(chatEndpoint('https://example.invalid/my/chat/completions')).toBe(
      'https://example.invalid/my/chat/completions',
    )
    for (const url of [
      'http://example.invalid',
      'https://secret@example.invalid',
      'https://example.invalid?key=test',
      'file:///tmp',
      'https://example.invalid/#oops',
    ])
      expect(() => chatEndpoint(url)).toThrow()
  })
})
