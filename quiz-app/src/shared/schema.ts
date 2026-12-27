import { z } from 'zod'
import { hashBlob, resolveImagePath, safePath } from './archive'
import type { Answer, BankRecord, GradingRule, QuestionItem, SourceKind } from './types'

const nonempty = z.string().refine((s) => !!s.trim())
const identifier = z.union([z.string(), z.number().int()]).nullish()
const headerSchema = z.object({
  title: z.string().nullish(),
  meta: z.object({
    schema_version: z.string(),
    total_questions: z.number().int().positive(),
    title: z.string().nullish(),
    chapter_title: z.string().nullish(),
    course_title: z.string().nullish(),
    exporter_version: z.string().nullish(),
    source_url: z.string().nullish(),
    warnings: z.array(z.string()).default([]),
    diagnostics: z.object({ paper_kind: z.string().nullish(), course_id: identifier }).nullish(),
  }),
  questions: z.array(z.unknown()),
})
const answer = z.union([z.string(), z.array(z.string())])
const questionSchema = z.object({
  index: z.number().int().positive(),
  type: z.enum(['single', 'judge', 'multi', 'fill', 'short', 'unknown']),
  stem: nonempty,
  options: z.array(z.object({ key: z.string().regex(/^[A-Z]$/), text: nonempty })),
  correct_answer: answer,
  user_answer: answer,
  is_correct: z.boolean().nullish(),
  score: z.number().finite().nullish(),
  max_score: z.number().finite().nullish(),
  analysis: z.string().nullish(),
  assets: z.array(z.object({ local_path: z.string().nullish() })).default([]),
})
type Header = z.infer<typeof headerSchema>['meta']
type RawQuestion = z.infer<typeof questionSchema>

export class UnknownQuestion extends Error {}

const values = (input: Answer) => (typeof input === 'string' ? [input] : input)
const self = (reason: string): GradingRule => ({ kind: 'self', reason })

function choiceRule(q: RawQuestion, keys: Set<string>): GradingRule {
  if (keys.size < 2) throw new Error('客观题至少需要两个选项')
  for (const [label, value] of [
    ['标准答案', q.correct_answer],
    ['原卷作答', q.user_answer],
  ] as const) {
    if (q.type === 'multi') {
      if (!Array.isArray(value) || value.some((k) => !keys.has(k)))
        throw new Error(`${label}必须是有效选项键数组`)
      if (new Set(value).size !== value.length) throw new Error(`${label}包含重复选项`)
    } else if (value !== '' && (typeof value !== 'string' || !keys.has(value))) {
      throw new Error(`${label}必须是单个有效选项键`)
    }
  }
  return { kind: 'choice', keys: values(q.correct_answer) }
}

// In schema 1.0 numbered answers were joined into a single string. Only assign slots
// when the labels are unambiguous and within bounds; never shift a missing answer.
function legacySlots(text: string, count?: number): string[] | null {
  const markers = Array.from(text.matchAll(/\((\d+)\)|（(\d+)）/g))
  if (!markers.length) return count && !text.trim() ? Array<string>(count).fill('') : [text]
  if (text.slice(0, markers[0].index).trim()) return null
  const slots = Array<string>(count ?? markers.length).fill('')
  const seen = new Set<number>()
  for (const [i, marker] of markers.entries()) {
    const n = Number(marker[1] ?? marker[2])
    if (n < 1 || n > slots.length || seen.has(n) || (i && !/\s/.test(text[marker.index - 1]))) return null
    seen.add(n)
    const value = text.slice(marker.index + marker[0].length, markers[i + 1]?.index).trim()
    if (!count && (!value || value === 'undefined' || value === 'null')) return null
    slots[n - 1] = value
  }
  return slots
}

function plainFill(text: string, meta: Header): string | null {
  const oldMarkdown =
    meta.schema_version === '1.1.0' && /^2\.(?:1\.\d+|2\.0)$/.test(meta.exporter_version ?? '')
  if (oldMarkdown && /^[\p{L}\p{N}]+(?:\\_[\p{L}\p{N}]+)+$/u.test(text.trim())) {
    return text.replaceAll('\\_', '_')
  }
  // Keep backslashes, rich content and possible statement separators intact for self assessment.
  if (/[\\`${}\r\n]|<\/?[a-z!][^>]*>|\]\(|\*\*|\^\d|\w+\([^)]*\)/iu.test(text)) return null
  if (
    /[;；]/.test(text) &&
    /[=+\-*/<>()\[\]]|\b(?:return|select|print|import|break|continue|throw)\b/i.test(text)
  )
    return null
  return text
}

function fillRule(correct: string[], meta: Header): GradingRule {
  const alternatives: string[][] = []
  for (const item of correct) {
    const plain = plainFill(item, meta)
    if (plain === null) return self('参考答案含富文本、代码、公式或有歧义的转义，请自行核对')
    const candidates = plain
      .split(/[;；]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!candidates.length) return self('未找到明确的填空候选答案')
    alternatives.push(candidates)
  }
  return { kind: 'fill', alternatives }
}

function imagePaths(fields: string[]): string[] {
  const paths = new Set<string>()
  function add(src: string) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src.trim())) paths.add('外部图片（已阻止）')
    else paths.add(resolveImagePath(src))
  }
  for (const text of fields) {
    const prose = text.replace(/(?<![`\\])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '')
    for (const match of prose.matchAll(/(?<!\\)!\[(?:\\.|[^\]\\])*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g))
      add(match[1] ?? match[2])
    for (const [tag] of prose.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const src = tag.match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
      if (src) add(src[1] ?? src[2] ?? src[3])
    }
  }
  return [...paths]
}

function normalizeQuestion(
  raw: unknown,
  index: number,
  bankId: string,
  meta: Header,
  allowUnknown: boolean,
): QuestionItem {
  const parsed = questionSchema.safeParse(raw)
  if (!parsed.success)
    throw new Error(`${parsed.error.issues[0].path.join('.') || '题目'} 缺失、为空或类型不正确`)
  const q = parsed.data
  if (q.index !== index) throw new Error(`题号不连续，实际题号 ${q.index}`)
  const keys = new Set(q.options.map((o) => o.key))
  if (keys.size !== q.options.length) throw new Error('选项键重复')
  let correctAnswer = q.correct_answer
  let originUserAnswer = q.user_answer
  if (
    !values(correctAnswer).length ||
    values(correctAnswer).some((v) => !v.trim() || /^(undefined|null)$/.test(v.trim()))
  ) {
    throw new Error('参考答案为空或缺失')
  }
  const warnings: string[] = []
  let grading: GradingRule
  const legacy = meta.schema_version === '1.0.0'
  if (q.type === 'unknown') {
    if (!legacy) throw new Error('当前版本不支持 unknown 题型')
    if (!allowUnknown) throw new UnknownQuestion('含旧版未识别题型，可确认按自评题导入')
    grading = self('旧版未识别题型，请自行核对')
  } else if (q.type === 'short') {
    if (typeof correctAnswer !== 'string' || typeof originUserAnswer !== 'string')
      throw new Error('主观题答案必须为字符串')
    grading = self('主观题请对照参考答案自评')
  } else if (q.type === 'fill') {
    if (!legacy && (!Array.isArray(correctAnswer) || !Array.isArray(originUserAnswer))) {
      throw new Error('1.1.0 填空题的标准答案和原卷作答必须为逐空数组')
    }
    const reference = typeof correctAnswer === 'string' ? legacySlots(correctAnswer) : correctAnswer
    const submitted =
      typeof originUserAnswer === 'string'
        ? legacySlots(originUserAnswer, reference?.length)
        : originUserAnswer
    correctAnswer = reference ?? values(correctAnswer)
    originUserAnswer = submitted ?? values(originUserAnswer)
    if (!reference || !submitted) {
      grading = self('旧版填空编号有歧义，已保留原文')
    } else {
      grading = fillRule(reference, meta)
    }
    if (originUserAnswer.length !== correctAnswer.length)
      warnings.push('原卷作答与标准答案空数不一致，按原位显示')
    const placeholders = q.stem.match(/_{6,}/g)?.length
    if (placeholders && placeholders !== correctAnswer.length)
      warnings.push('题干空位数与标准答案不一致，请核对')
  } else {
    grading = choiceRule(q, keys)
  }
  const criticalAssets = imagePaths([q.stem, ...q.options.map((o) => o.text), ...values(correctAnswer)])
  const otherAssets = imagePaths([q.analysis ?? '', ...values(originUserAnswer)])
  const declared = q.assets.flatMap((a) => (a.local_path ? [safePath(a.local_path)] : []))
  return {
    key: `${bankId}::${index}`,
    bankId,
    index,
    type: q.type,
    stem: q.stem,
    options: q.options,
    correctAnswer,
    originUserAnswer,
    grading,
    warnings,
    criticalAssets,
    assetPaths: [...new Set([...declared, ...criticalAssets, ...otherAssets])],
    analysis: q.analysis || null,
    maxScore: q.max_score ?? null,
    originScore: q.score ?? null,
    originIsCorrect: q.is_correct ?? null,
  }
}

export interface ReportHints {
  courseTitle?: string | null
  kind?: SourceKind
  paperId?: string
}

function identify(meta: Header, hints: ReportHints) {
  const kind = meta.diagnostics?.paper_kind
  const sourceKind: SourceKind =
    kind === 'exam' || kind === 'work'
      ? kind
      : (hints.kind ??
        (/\/exam(?:-ans)?\/|reVersionPaperMarkContentNew/i.test(meta.source_url ?? '') ? 'exam' : 'manual'))
  const params = new URLSearchParams(meta.source_url?.split('?')[1]?.split('#')[0])
  const courseId =
    String(meta.diagnostics?.course_id ?? '') || params.get('courseId') || params.get('courseid') || undefined
  const paperId =
    params.get('workId') || params.get('examId') || params.get('paperId') || hints.paperId || undefined
  const sourceRef = courseId || paperId ? { courseId, paperId } : undefined
  return { sourceKind, sourceRef }
}

export async function parseBank(raw: unknown, filename: string, hints: ReportHints, allowUnknown: boolean) {
  const parsed = headerSchema.safeParse(raw)
  if (!parsed.success)
    throw new Error(`题库字段 ${parsed.error.issues[0].path.join('.') || 'JSON'} 不完整或类型不正确`)
  const { meta, questions: rows } = parsed.data
  if (!['1.0.0', '1.1.0'].includes(meta.schema_version))
    throw new Error(`不支持题库版本 ${meta.schema_version}`)
  if (meta.total_questions !== rows.length)
    throw new Error(`题数不符，声明 ${meta.total_questions} 题，实际 ${rows.length} 题`)
  const id = crypto.randomUUID()
  const questions = rows.map((row, i) => {
    try {
      return normalizeQuestion(row, i + 1, id, meta, allowUnknown)
    } catch (error) {
      if (error instanceof Error) error.message = `第 ${i + 1} 题：${error.message}`
      throw error
    }
  })
  const digest = (rows: unknown[]) => hashBlob(new Blob([JSON.stringify(rows)]))
  const contentHash = await digest(
    questions.map((q) => [
      q.index,
      q.type,
      q.stem,
      q.options.map((o) => [o.key, o.text]),
      q.correctAnswer,
      q.maxScore,
      q.analysis,
    ]),
  )
  const originHash = await digest(
    questions.map((q) => [q.index, q.originUserAnswer, q.originIsCorrect, q.originScore]),
  )
  const title =
    meta.chapter_title?.trim() ||
    meta.title?.trim() ||
    parsed.data.title?.trim() ||
    filename
      .replace(/^\d+[_ .-]+/, '')
      .replace(/\.json$/i, '')
      .trim() ||
    '未命名题库'
  const { sourceKind, sourceRef } = identify(meta, hints)
  const now = Date.now()
  const bank: BankRecord = {
    id,
    title,
    courseTitle: meta.course_title?.trim() || hints.courseTitle?.trim() || null,
    categoryId: sourceKind,
    sourceKind,
    sourceRef,
    sourceFileName: filename,
    sortOrder: 0,
    importedAt: now,
    updatedAt: now,
    tags: [],
    pinned: false,
    favorite: false,
    fingerprintVersion: 1,
    contentHash,
    originHash,
    missingAssets: [],
    questionCount: questions.length,
    gradingOptions: { ignoreCase: false, ignoreSpaces: false },
    warnings: [
      ...meta.warnings,
      ...questions.flatMap((q) => q.warnings.map((text) => `第 ${q.index} 题：${text}`)),
    ],
  }
  return { bank, questions }
}
