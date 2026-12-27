import { createRequire } from 'node:module'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parseFiles, resolveImagePath, safePath, unpackZip } from '../../src/core/importer'
import type { VirtualFile } from '../../src/core/types'

const { createEnv, buildSyntheticWorkHtml, buildWorkListHtml, mockResponse, PNG_BYTES } = createRequire(
  import.meta.url,
)('../../../exporter/tests/offline_test.cjs')

function file(relativePath: string, data: unknown, sourceId = 'folder'): VirtualFile {
  const blob = data instanceof Blob ? data : new Blob([JSON.stringify(data)])
  return { relativePath, sourceId, readBlob: async () => blob }
}

function bank(questions: unknown[], meta: object = {}) {
  return { meta: { schema_version: '1.1.0', total_questions: questions.length, ...meta }, questions }
}
const judge = {
  type: 'judge',
  index: 1,
  stem: '示例判断',
  options: [
    { key: 'A', text: '错' },
    { key: 'B', text: '对' },
  ],
  correct_answer: 'A',
  user_answer: '',
  is_correct: null,
  analysis: null,
  max_score: null,
  score: null,
}
const fill = { ...judge, type: 'fill', options: [], correct_answer: ['甲'], user_answer: [''] }
const single = async (question: object, meta: object = {}) =>
  parseFiles([file('01_测试.json', bank([question], meta))])

async function zipOf(files: Record<string, string | Uint8Array>) {
  const zip = new JSZip()
  for (const [path, data] of Object.entries(files)) zip.file(path, data, { createFolders: false })
  return new Blob([await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })])
}

describe('导出器对接', () => {
  it('同一份合成作业经 JSON、实际下载的单章 ZIP、批量 ZIP 和展开文件夹导入结果一致', async () => {
    const html = buildSyntheticWorkHtml()
    const courseTitle = '合成课程'
    const work = createEnv({ html })
    const list = createEnv({
      url: 'https://mooc1.chaoxing.com/mooc2/work/list?courseId=990001',
      html: buildWorkListHtml([
        { dataUrl: work.window.location.href, title: '作业一', status: '已完成' },
        { dataUrl: '', title: '作业二', status: '未交' },
      ]),
    })
    try {
      await Promise.all([work.api.ready, list.api.ready])
      work.window.console = list.window.console = { info() {}, log() {}, table() {}, warn() {}, error() {} }
      let singleZip: Blob | undefined
      work.window.URL.createObjectURL = (blob: Blob) => {
        singleZip = blob
        return 'blob:single'
      }
      const result = await work.api.run({ autoDownload: true, courseTitle })
      expect(result.validation.passed).toBe(true)
      expect(singleZip).toBeInstanceOf(Blob)
      list.setFetch(async (url: string) => mockResponse(url, 'text/html;charset=UTF-8', html))
      const batch = await list.api.batchExportReviewed({ courseTitle })
      expect(batch.report.summary.exported).toBe(1)
      const files = await unpackZip(batch.zipBlob)
      const imports = await Promise.all([
        parseFiles([file('直接.json', result.bank)]),
        parseFiles([file('单章.zip', singleZip)]),
        parseFiles([file('批量.zip', batch.zipBlob)]),
        parseFiles([...files].map(([name, blob]) => file('目录/' + name, blob))),
      ])
      for (const entry of imports) {
        expect(entry.errors).toEqual([])
        expect(entry.bundles).toHaveLength(1)
        const { bank: record, questions } = entry.bundles[0]
        expect(record.contentHash).toEqual(imports[0].bundles[0].bank.contentHash)
        expect(record.originHash).toEqual(imports[0].bundles[0].bank.originHash)
        expect(record.sourceKind).toBe('work')
        expect(record.sourceRef?.paperId).toBe('990010')
        expect(questions.map((q) => q.type)).toEqual(['single', 'judge', 'multi', 'fill', 'short'])
        expect(questions[3].originUserAnswer).toEqual(['答对甲', '答错乙', ''])
        expect(questions[3].grading).toMatchObject({
          kind: 'fill',
          alternatives: [['答对甲', '甲备选'], ['答对乙'], ['答对丙']],
        })
        expect(questions[4].grading.kind).toBe('self')
      }
      expect(new Set(imports.map((r) => r.bundles[0].bank.id)).size).toBe(4)
      expect(imports[2].notices.join()).toContain('跳过 1')
    } finally {
      work.close()
      list.close()
    }
  })
})

describe('报告、版本与校验', () => {
  it('按报告顺序导入完整条目，保留分页、未声明、缺失、重复及源端异常提示', async () => {
    const report = {
      schema_version: '1.1.0',
      course_title: '合成报告课程',
      list_kind: 'exam',
      items: [
        { action: 'exported', json: 'b.json', work_id: '20' },
        { action: 'failed', errors: ['合成失败'] },
        { action: 'skipped', reason: '合成跳过' },
        { action: 'exported', json: 'a.json' },
        { action: 'exported', json: 'a.json' },
        { action: 'exported', json: 'missing.json' },
      ],
      summary: { total_items: 6, exported: 3 },
      pagination: {
        loaded_pages: [1],
        expected_pages: 3,
        failed_pages: [{ page: 2, reason: '超时' }],
        page_limit: 2,
        complete: false,
      },
    }
    const result = await parseFiles([
      file('全课/batch_report.json', report),
      file('全课/a.json', bank([judge])),
      file('全课/b.json', bank([judge])),
      file('全课/额外.json', bank([judge])),
    ])
    expect(result.bundles.map((b) => b.bank.title)).toEqual(['b', 'a'])
    expect(result.bundles[0].bank).toMatchObject({
      sourceKind: 'exam',
      courseTitle: '合成报告课程',
      sourceRef: { paperId: '20' },
    })
    for (const label of ['重复路径', '文件缺失', 'exported']) expect(result.errors.join()).toContain(label)
    for (const label of ['未被报告声明', '1/3', '超时', '上限 2', '合成失败', '合成跳过'])
      expect(result.notices.join()).toContain(label)
  })
  it('未知报告必须经确认扫描，仍拒绝未知题库版本', async () => {
    const files = [
      file('batch_report.json', { schema_version: '99.9.9' }),
      file('题库.json', bank([judge])),
      file('新版.json', bank([judge], { schema_version: '99.9.9' })),
    ]
    expect(await parseFiles(files)).toMatchObject({ canScan: true, bundles: [] })
    const scanned = await parseFiles(files, { scan: true })
    expect(scanned.bundles).toHaveLength(1)
    expect(scanned.errors.join()).toContain('99.9.9')
  })
  it.each([
    { type: 'single', correct_answer: 'BD' },
    { user_answer: 'Z' },
    { options: [judge.options[0], judge.options[0]] },
    { type: 'multi', correct_answer: ['A', 'A'], user_answer: [] },
    { type: 'multi', correct_answer: ['A'], user_answer: ['A', 'A'] },
    { type: 'fill', correct_answer: ['甲'], user_answer: '' },
    { score: '0' },
    { stem: ' ' },
    { index: 3 },
  ])('题目异常回滚本卷并提示题号 %o', async (partial) => {
    const invalid = { ...judge, index: 2, ...partial }
    const result = await parseFiles([
      file('不合法.json', bank([judge, invalid])),
      file('正常.json', bank([judge])),
    ])
    expect(result.bundles).toHaveLength(1)
    expect(result.errors.join()).toContain('第 2 题')
  })
  it('旧包 unknown 仅允许在有参考答案并显式确认后按自评题导入', async () => {
    const legacy = { schema_version: '1.0.0' }
    const question = { ...judge, type: 'unknown' }
    expect(await single(question, legacy)).toMatchObject({ hasUnknown: true, bundles: [] })
    const parsed = await parseFiles([file('旧版.json', bank([question], legacy))], { allowUnknown: true })
    expect(parsed.bundles[0].questions[0].grading.kind).toBe('self')
    expect((await single({ ...question, correct_answer: '' }, legacy)).hasUnknown).toBe(false)
  })
})

describe('判分数据与指纹', () => {
  it('保留反序判断选项，内容指纹独立于来源参数与原卷作答', async () => {
    const first = (await single(judge)).bundles[0]
    expect(first.questions[0]).toMatchObject({
      options: judge.options,
      grading: { kind: 'choice', keys: ['A'] },
      originIsCorrect: null,
    })
    const other = (
      await single({ ...judge, user_answer: 'B' }, { source_url: 'https://example.com/exam/?examId=1' })
    ).bundles[0]
    expect(other.bank.contentHash).toEqual(first.bank.contentHash)
    expect(other.bank.originHash).not.toEqual(first.bank.originHash)
    const changed = (await single({ ...judge, options: [judge.options[0], { key: 'B', text: '其他' }] }))
      .bundles[0]
    expect(changed.bank.contentHash).not.toEqual(first.bank.contentHash)
    expect(first.bank.title).toBe('测试')
  })
  it('按旧版显式编号补原位，无法可靠定位时保留原文自评', async () => {
    const legacy = { schema_version: '1.0.0' }
    const input = { ...fill, correct_answer: '（1）甲 (2) 乙 （3） 丙', user_answer: '(1) 甲 (3) 丙' }
    const result = (await single(input, legacy)).bundles[0].questions[0]
    expect(result.correctAnswer).toEqual(['甲', '乙', '丙'])
    expect(result.originUserAnswer).toEqual(['甲', '', '丙'])
    for (const correct_answer of ['(1) 甲 (3) 丙', '(1) 甲 (1) 乙', 'f(1)']) {
      const q = (await single({ ...input, correct_answer }, legacy)).bundles[0].questions[0]
      expect(q.grading.kind).toBe('self')
      expect(q.correctAnswer).toEqual([correct_answer])
    }
  })
  it('结构化数组保留序号、空串与大小写，早期普通转义按版本区分', async () => {
    const current = {
      ...fill,
      correct_answer: ['(1) 甲', 'MB；Mb', 'user_id'],
      user_answer: ['甲', '', '丙'],
    }
    const q = (await single(current)).bundles[0].questions[0]
    expect(q.originUserAnswer).toEqual(current.user_answer)
    expect(q.grading).toEqual({ kind: 'fill', alternatives: [['(1) 甲'], ['MB', 'Mb'], ['user_id']] })
    const old = { ...fill, correct_answer: ['user\\_id'] }
    const fixed = (await single(old, { exporter_version: '2.1.1' })).bundles[0].questions[0]
    expect(fixed.correctAnswer).toEqual(['user\\_id'])
    expect(fixed.grading).toEqual({ kind: 'fill', alternatives: [['user_id']] })
    for (const text of ['user\\_id', 'x++;', '$x^2$', '![图](assets/1.png)', 'C:\\temp', '`foo()`', '；;']) {
      const q = (await single({ ...fill, correct_answer: [text] }, { exporter_version: '2.2.1' })).bundles[0]
        .questions[0]
      expect(q.grading.kind).toBe('self')
    }
  })
})

describe('资源与归档', () => {
  const path = '配图/q1.png'
  const imgBank = bank([
    {
      ...judge,
      stem: '![图](配图/q1.png)',
      analysis: '<table><td colspan="2"><img src="配图/解析.png"></td></table>',
    },
  ])
  it('分包、分目录查找同名图片，区分关键图片与仅解析缺图', async () => {
    const data = JSON.stringify(imgBank)
    const first = await zipOf({ 'a/q.json': data, [`a/${path}`]: PNG_BYTES, 'b/q.json': data })
    const second = await zipOf({ 'a/q.json': data, [`a/${path}`]: '图片损坏' })
    const result = await parseFiles([file('1.zip', first), file('2.zip', second)])
    expect(result.errors).toEqual([])
    const [ok, absent, damaged] = result.bundles
    expect(ok.assets[0].blob.type).toBe('image/png')
    expect(ok.questions[0].criticalAssets).toEqual([path])
    expect(ok.bank.missingAssets).toEqual(['配图/解析.png'])
    for (const bundle of [absent, damaged]) {
      expect(bundle.assets).toHaveLength(0)
      expect(bundle.bank.missingAssets).toContain(path)
      expect(bundle.bank.contentHash).toEqual(ok.bank.contentHash)
      expect(bundle.original.rawHash).toEqual(ok.original.rawHash)
    }
  })
  it('绝对、越界、路径归一化后重名或数量体积超限均拒绝', async () => {
    for (const path of ['../q', 'a/../q', 'C:\\a', '/x', '\\\\server\\q'])
      expect(() => safePath(path)).toThrow()
    expect(() => resolveImagePath('%2E%2e/secret')).toThrow()
    expect(resolveImagePath('./%E5%9B%BE.png')).toBe('图.png')
    await expect(unpackZip(await zipOf({ '../q': 'x' }))).rejects.toThrow('路径')
    await expect(unpackZip(await zipOf({ 'a/b': 'x', 'a\\b': 'y' }))).rejects.toThrow('重复')
    const zip = await zipOf({ 'long.bin': 'x'.repeat(2000), 'short.bin': 'y' })
    await expect(unpackZip(zip, { maxFile: 100 })).rejects.toThrow('限制')
    await expect(unpackZip(zip, { maxCount: 1 })).rejects.toThrow('限制')
    await expect(unpackZip(zip, { maxTotal: 1500 })).rejects.toThrow('限制')
  })
  it('损坏的 ZIP 校验和不得静默通过', async () => {
    const zip = await zipOf({ 'a.json': '{}' })
    const data = new Uint8Array(await zip.arrayBuffer())
    const offset = new DataView(data.buffer).getUint32(data.byteLength - 6, true)
    data[offset + 16] ^= 1
    await expect(unpackZip(new Blob([data]))).rejects.toThrow('校验失败')
  })
})
