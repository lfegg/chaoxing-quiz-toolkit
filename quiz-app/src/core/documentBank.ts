import type { DraftQuestion } from './documentParser'
import type { Verdict } from './documentReview'
import { parseBank } from './schema'
import { importLimits } from './archive'

export type Row = DraftQuestion & {
  skipped?: boolean
  review?: Verdict
  confirmed?: boolean
}

export const isChoice = (type: Row['type']) => type === 'single' || type === 'multi' || type === 'judge'
export const needsConfirmation = (q: Row) => !q.confirmed && (q.warnings.length > 0 || q.review?.ok === false)

export function checkRow(q: Row): string {
  if (!q.stem.trim()) return '题干不能为空'
  if (!q.answer.trim()) return '缺少参考答案'
  if (isChoice(q.type)) {
    const keys = new Set(q.options.map((o) => o.key))
    if (keys.size !== q.options.length) return '选项字母重复，请删除重复项或修改原文'
    if (keys.size < 2 || q.options.some((o) => !/^[A-Z]$/.test(o.key) || !o.text.trim()))
      return '至少需要两个有效选项，内容不能为空'
    if (q.type === 'judge' && keys.size !== 2) return '判断题需要两个选项'
    if (q.type !== 'multi' && q.answer.length !== 1) return '只能选择一个正确选项，请核对题型'
    if ([...q.answer].some((k) => !keys.has(k))) return '答案包含不存在的选项'
    if (new Set(q.answer).size !== q.answer.length) return '答案包含重复选项'
  } else {
    if (q.options.length) return '仍有选项，请核对题型或删除多余选项'
    if (q.type === 'fill' && q.answer.split('|').some((s) => !s.trim())) return '请补齐每一空的参考答案'
  }
  return ''
}

export function updateRow(q: Row, change: Partial<DraftQuestion>): Row {
  return { ...q, ...change, confirmed: false, review: undefined }
}

export async function makeDocumentFile(title: string, rows: Row[], forImport: boolean) {
  const included = rows.filter((q) => !q.skipped)
  if (!title.trim() || !included.length) throw Error('请填写题库名称并至少保留一道题')
  const questions = included.map((q, i) => {
    const error = checkRow(q)
    if (error || needsConfirmation(q)) throw Error('原题 ' + q.number + '：' + (error || '请先核对疑点'))
    if (forImport && !q.review) throw Error('请先完成全部保留题目的 AI 校验')
    const answer =
      q.type === 'multi'
        ? q.options.map((o) => o.key).filter((k) => q.answer.includes(k))
        : q.type === 'fill'
          ? q.answer.split('|').map((s) => s.trim())
          : q.answer.trim()
    return {
      index: i + 1,
      type: q.type,
      stem: q.stem.trim(),
      options: q.options.map((o) => ({ key: o.key, text: o.text.trim() })),
      correct_answer: answer,
      user_answer: q.type === 'multi' ? [] : Array.isArray(answer) ? answer.map(() => '') : '',
      is_correct: null,
      score: null,
      max_score: null,
      analysis: q.analysis.trim() || null,
      assets: [],
      source: { section: q.section, number: q.number },
      review: q.confirmed ? 'manual' : q.review ? 'ai_checked' : 'unchecked',
    }
  })
  const unchecked = included.filter((q) => !q.review).length
  const data = {
    meta: {
      schema_version: '1.1.0',
      chapter_title: title.trim(),
      total_questions: questions.length,
      warnings: unchecked ? [unchecked + ' 题未经过 AI 校验，请核对题目和答案'] : [],
      diagnostics: { paper_kind: 'manual' },
    },
    questions,
  }
  const safe = Array.from(title.trim().replace(/[^\p{L}\p{N}() _-]/gu, '_'))
    .slice(0, 100)
    .join('')
  const file = new File([JSON.stringify(data, null, 2)], '拾题-' + safe + '.json', {
    type: 'application/json',
  })
  if (file.size > importLimits.maxFile) throw Error('题库文件超过 64 MiB，请分批转换')
  // Also exercise the actual importer before releasing a standalone file.
  await parseBank(data, file.name, {}, false)
  return file
}
