import { z } from 'zod'
import { hashBlob, importLimits, safePath, unpackZip } from './archive'
import { parseBank, UnknownQuestion } from './schema'
import type { ReportHints } from './schema'
import type { AssetRecord, Bundle, VirtualFile } from './types'

export { hashBlob, resolveImagePath, safePath, unpackZip } from './archive'

export interface ParseResult {
  bundles: Bundle[]
  notices: string[]
  errors: string[]
  canScan: boolean
  hasUnknown: boolean
}

interface ParseOptions {
  scan?: boolean
  allowUnknown?: boolean
}
interface Candidate {
  path: string
  hints: ReportHints
  questionCount?: number
}
const directory = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const isReport = (path: string) => basename(path).toLowerCase() === 'batch_report.json'
const message = (error: unknown) => (error instanceof Error ? error.message : '文件读取失败')

async function parseJson(blob: Blob): Promise<unknown> {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer())
    return JSON.parse(text)
  } catch {
    throw new Error('不是有效的 UTF-8 JSON 文件')
  }
}

const count = z.number().int().nonnegative()
const reportSchema = z.object({
  schema_version: z.literal('1.1.0'),
  list_kind: z.enum(['work', 'exam']).optional(),
  course_title: z.string().nullish(),
  summary: z.object({
    exported: count,
    total_items: count.optional(),
    failed: count.optional(),
    skipped_not_reviewed: count.optional(),
  }),
  pagination: z
    .object({
      complete: z.boolean(),
      expected_pages: count,
      loaded_pages: z.array(count),
      failed_pages: z.array(z.union([count, z.object({ page: count, reason: z.string().optional() })])),
      page_limit: count.optional(),
    })
    .optional(),
  items: z.array(
    z.object({
      action: z.enum(['exported', 'failed', 'skipped']),
      json: z.string().nullish(),
      title: z.string().nullish(),
      order: count.optional(),
      work_id: z.union([z.string(), z.number().int()]).nullish(),
      errors: z.array(z.string()).optional(),
      reason: z.string().nullish(),
      question_count: count.optional(),
    }),
  ),
})

function readReport(raw: unknown, file: string, result: ParseResult, declared: Set<string>): Candidate[] {
  const parsed = reportSchema.safeParse(raw)
  if (!parsed.success) {
    const field = parsed.error.issues[0].path.join('.')
    throw new Error(
      field === 'schema_version' ? '不支持该批量报告版本' : `批量报告损坏，检查 ${field || '文件格式'}`,
    )
  }
  const { items, summary, pagination, list_kind, course_title } = parsed.data
  const { notices, errors } = result
  if (pagination && !pagination.complete) {
    const failed = pagination.failed_pages.map((p) =>
      typeof p === 'number' ? p : p.page + (p.reason ? `（${p.reason}）` : ''),
    )
    const limit = pagination.page_limit ? `，页数上限 ${pagination.page_limit}` : ''
    notices.push(
      `${file} 列表采集不完整，已读取 ${pagination.loaded_pages.length}/${pagination.expected_pages} 页，失败页 ${failed.join('、') || '未记录'}${limit}`,
    )
  }
  const actual = {
    total_items: items.length,
    exported: items.filter((i) => i.action === 'exported').length,
    failed: items.filter((i) => i.action === 'failed').length,
    skipped_not_reviewed: items.filter((i) => i.action === 'skipped').length,
  }
  for (const key of Object.keys(actual) as (keyof typeof actual)[]) {
    if (summary[key] != null && summary[key] !== actual[key]) {
      errors.push(`${file} 汇总 ${key} 声明 ${summary[key]}，实际 ${actual[key]}`)
    }
  }
  notices.push(
    `${file} 源列表共 ${items.length} 项，已导出 ${actual.exported}，跳过 ${actual.skipped_not_reviewed}，失败 ${actual.failed}`,
  )
  const candidates: Candidate[] = []
  for (const [i, item] of items.entries()) {
    const label = `${file} 第 ${i + 1} 项`
    if (item.order != null && item.order !== i + 1) errors.push(`${label} 序号异常，实际为 ${item.order}`)
    if (item.action !== 'exported') {
      const reason = item.reason || item.errors?.join('、') || '未提供原因'
      notices.push(
        `${label} ${item.title ?? ''} 源端${item.action === 'failed' ? '失败' : '跳过'}：${reason}`,
      )
      continue
    }
    try {
      if (!item.json || !/\.json$/i.test(item.json) || isReport(item.json))
        throw new Error('题库 JSON 路径缺失或不合法')
      const path = directory(file) + safePath(item.json)
      if (declared.has(path)) throw new Error(`重复路径 ${path}`)
      declared.add(path)
      candidates.push({
        path,
        questionCount: item.question_count,
        hints: { kind: list_kind, courseTitle: course_title, paperId: String(item.work_id ?? '') },
      })
    } catch (error) {
      errors.push(`${label}：${message(error)}`)
      result.canScan = true
    }
  }
  return candidates
}

async function identifyCandidates(files: Map<string, Blob>, result: ParseResult, scan: boolean) {
  const jsons = [...files.keys()].filter((path) => /\.json$/i.test(path))
  const reports = jsons.filter(isReport)
  const banks = jsons.filter((path) => !isReport(path))
  if (!reports.length || scan) {
    if (!banks.length) result.errors.push('未找到题库 JSON')
    return banks.map((path): Candidate => ({ path, hints: {} }))
  }
  const selected: Candidate[] = []
  const declared = new Set<string>()
  for (const path of reports) {
    try {
      const raw = await parseJson(files.get(path)!)
      selected.push(...readReport(raw, path, result, declared))
    } catch (error) {
      result.errors.push(`${path}：${message(error)}，可改用扫描目录`)
      result.canScan = true
    }
  }
  for (const path of banks) {
    if (!declared.has(path)) {
      result.notices.push(`${path} 未被报告声明，未自动导入`)
      result.canScan = true
    }
  }
  return selected
}

// JSZip gives us untyped blobs. Never trust archive extensions or a caller-supplied MIME type.
async function asImage(blob: Blob): Promise<Blob | null> {
  const head = String.fromCharCode(...new Uint8Array(await blob.slice(0, 1024).arrayBuffer()))
  let type: string
  if (head.startsWith('\x89PNG\r\n\x1a\n') && head.slice(12, 16) === 'IHDR' && blob.size > 40) type = 'png'
  else if (head.startsWith('\xff\xd8\xff') && blob.size > 10) type = 'jpeg'
  else if (/^GIF8[79]a/.test(head) && blob.size > 13) type = 'gif'
  else if (head.startsWith('RIFF') && head.slice(8, 15) === 'WEBPVP8') type = 'webp'
  else if (head.startsWith('BM') && blob.size > 26) type = 'bmp'
  else if (head.slice(4, 8) === 'ftyp' && /avi[fs]/.test(head.slice(8, 64))) type = 'avif'
  else if (/^(II[\x2a\x2b]\0|MM\0[\x2a\x2b])/.test(head)) type = 'tiff'
  else if (head.startsWith('\0\0\x01\0') && blob.size > 22) type = 'x-icon'
  else if (/<svg\b/i.test(head)) {
    const xml = (await blob.text()).replace(/<!--[\s\S]*?-->/g, '').trim()
    if (
      !/^(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg\b/i.test(xml) ||
      /<(?:script|foreignObject)\b|\son\w+\s*=|(?:href|src)\s*=\s*["'](?!#)/i.test(xml)
    )
      return null
    type = 'svg+xml'
  } else return null
  const image = blob.slice(0, blob.size, `image/${type}`)
  if (typeof Image === 'undefined' || !Image.prototype.decode) return image
  const url = URL.createObjectURL(image)
  try {
    const element = new Image()
    element.src = url
    await element.decode()
    return image
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function parseRoot(files: Map<string, Blob>, result: ParseResult, options: ParseOptions) {
  const candidates = await identifyCandidates(files, result, !!options.scan)
  for (const { path, hints, questionCount } of candidates) {
    try {
      const rawJson = files.get(path)
      if (!rawJson) {
        result.canScan = true
        throw new Error('报告声明的文件缺失')
      }
      const raw = await parseJson(rawJson)
      const { bank, questions } = await parseBank(raw, basename(path), hints, !!options.allowUnknown)
      if (questionCount !== undefined && questionCount !== questions.length) {
        result.errors.push(`${path} 报告题数 ${questionCount}，题库实际 ${questions.length}`)
      }
      const assets: AssetRecord[] = []
      const bankId = bank.id
      for (const relativePath of new Set(questions.flatMap((q) => q.assetPaths))) {
        const file = files.get(directory(path) + relativePath)
        const blob = file && (await asImage(file))
        if (blob) assets.push({ bankId, relativePath, blob, hash: await hashBlob(blob) })
        else bank.missingAssets.push(relativePath)
      }
      if (bank.missingAssets.length)
        result.notices.push(`${path} 图片缺失或损坏：${bank.missingAssets.join('、')}`)
      const self = questions.filter((q) => q.grading.kind === 'self')
      if (self.length) result.notices.push(`${path} 有 ${self.length} 道题需要自评`)
      if (bank.warnings.length) result.notices.push(`${path} 有 ${bank.warnings.length} 条题库警告`)
      bank.sortOrder = result.bundles.length
      result.bundles.push({
        bank,
        questions,
        assets,
        original: { bankId, rawJson, rawHash: await hashBlob(rawJson) },
      })
    } catch (error) {
      if (error instanceof UnknownQuestion) result.hasUnknown = true
      result.errors.push(`${path}：${message(error)}`)
    }
  }
}

async function readFolder(files: VirtualFile[]) {
  const entries = new Map<string, Blob>()
  const { maxFile, maxTotal, maxCount } = importLimits
  if (files.length > maxCount) throw new Error(`文件夹超过 ${maxCount} 项限制`)
  let total = 0
  for (const file of files) {
    const path = safePath(file.relativePath)
    if (entries.has(path)) throw new Error(`重复的文件路径 ${path}`)
    const blob = await file.readBlob()
    total += blob.size
    if (blob.size > maxFile || total > maxTotal)
      throw new Error('文件夹大小超出限制（单文件 64 MiB，合计 256 MiB）')
    entries.set(path, blob)
  }
  return entries
}

export async function parseFiles(files: VirtualFile[], options: ParseOptions = {}): Promise<ParseResult> {
  const result: ParseResult = { bundles: [], notices: [], errors: [], canScan: false, hasUnknown: false }
  const roots = new Map<string, VirtualFile[]>()
  for (const file of files) {
    const group = roots.get(file.sourceId) ?? []
    group.push(file)
    roots.set(file.sourceId, group)
  }
  for (const group of roots.values()) {
    const folder = group.filter((file) => !/\.zip$/i.test(file.relativePath))
    if (folder.length) {
      try {
        await parseRoot(await readFolder(folder), result, options)
      } catch (error) {
        result.errors.push(`${folder[0].relativePath}：${message(error)}`)
      }
    }
    for (const archive of group.filter((file) => /\.zip$/i.test(file.relativePath))) {
      try {
        safePath(archive.relativePath)
        await parseRoot(await unpackZip(await archive.readBlob()), result, options)
      } catch (error) {
        result.errors.push(`${archive.relativePath}：${message(error)}`)
      }
    }
  }
  return result
}
