import JSZip from 'jszip'
import { z } from 'zod'
import { db } from '../renderer/db/database'
import { hashBlob, parseFiles, safePath, unpackZip } from './importer'
import type { BankRecord, Bundle, Category, VirtualFile } from './types'

const MiB = 1024 * 1024
const limits = { maxFile: 128 * MiB, maxTotal: 512 * MiB, maxCount: 20_000 }
const id = z.uuid()
const count = z.number().int().nonnegative()
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const answer = z.union([z.string(), z.array(z.string())])
const options = z.object({ ignoreCase: z.boolean(), ignoreSpaces: z.boolean() })
const categoryId = z.union([id, z.enum(['work', 'exam', 'mistakes', 'manual'])])
const category = z.object({
  id: categoryId,
  name: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  sortOrder: z.number(),
  collapsed: z.boolean(),
})
const bankInfo = z.object({
  id,
  categoryId,
  title: z.string().min(1),
  customTitle: z.string().optional(),
  courseTitle: z.string().nullable(),
  sourceKind: z.enum(['work', 'exam', 'manual']),
  sourceFileName: z.string(),
  sourceRef: z.object({ courseId: z.string().optional(), paperId: z.string().optional() }).optional(),
  importedAt: count,
  updatedAt: count,
  tags: z.array(z.string()),
  sortOrder: z.number(),
  pinned: z.boolean(),
  favorite: z.boolean(),
  gradingOptions: options,
  fingerprintVersion: z.literal(1),
  contentHash: digest,
  originHash: digest,
  questionCount: z.number().int().positive(),
  missingAssets: z.array(z.string()),
})
const link = { bankId: id, questionKey: z.string() }
const progress = z.object({
  ...link,
  attemptCount: count,
  wrongCount: count,
  partialCount: count,
  currentStreak: count,
  lastResult: z.enum(['unseen', 'correct', 'partial', 'wrong']),
  lastUserAnswer: answer.nullable(),
  lastPracticedAt: count.nullable(),
  manual: z.enum(['auto', 'include', 'exclude']),
  everAddedManually: z.boolean(),
  mastered: z.boolean(),
  dueOn: z.iso.date().nullable(),
  isFavorite: z.boolean(),
  note: z.string(),
})
const attempt = z.object({
  ...link,
  id,
  sessionId: id,
  result: z.enum(['correct', 'partial', 'wrong']),
  userAnswer: answer,
  gradedBy: z.enum(['auto', 'self']),
  matchedBlanks: count.optional(),
  totalBlanks: count.optional(),
  createdAt: count,
})
const session = z.object({
  id,
  bankId: id,
  mode: z.enum(['practice', 'exam']),
  source: z.enum(['all', 'unseen', 'mistakes', 'today', 'favorites', 'custom']),
  items: z
    .array(
      z.object({
        questionKey: z.string(),
        attemptId: id,
        answer: answer.nullable(),
        flagged: z.boolean(),
        state: z.enum(['empty', 'draft', 'pendingSelf', 'graded', 'omitted']),
      }),
    )
    .min(1),
  cursor: count,
  gradingOptions: options,
  status: z.enum(['active', 'awaitingSelf', 'completed', 'abandoned']),
  revision: count,
  updatedAt: count,
  submittedAt: count.nullable(),
})
const archived = z.object({
  bank: bankInfo,
  rawHash: digest,
  assets: z.array(z.object({ relativePath: z.string(), hash: digest })),
  progress: z.array(progress),
  attempts: z.array(attempt),
  sessions: z.array(session),
  lastSessionId: id.nullable(),
  shuffled: z.array(id).default([]),
})
const manifest = z.object({
  format: z.literal('shiti-backup'),
  version: z.literal(1),
  fingerprintVersion: z.literal(1),
  generatedAt: z.iso.datetime(),
  lastActiveBankId: id.nullable(),
  categories: z.array(category),
  banks: z.array(archived).min(1),
})
type Archive = z.infer<typeof archived>
type Manifest = z.infer<typeof manifest>

function check(condition: unknown, message = '备份中的记录或引用不一致'): asserts condition {
  if (!condition) throw new Error(message)
}

function unique(ids: string[]) {
  const result = new Set(ids)
  check(result.size === ids.length, '备份包含重复的编号或路径')
  return result
}

// A checksum detects corruption, but does not make a file trustworthy. Check
// the graph independently before it can be used to construct database keys.
function validateRelations(data: Manifest) {
  const banks = unique(data.banks.map((b) => b.bank.id))
  const categories = unique(data.categories.map((c) => c.id))
  check(!data.lastActiveBankId || banks.has(data.lastActiveBankId))
  unique(data.banks.flatMap((b) => b.sessions.map((s) => s.id)))
  const graded = unique(data.banks.flatMap((b) => b.attempts.map((a) => a.id)))
  unique(data.banks.flatMap((b) => b.sessions.flatMap((s) => s.items.map((i) => i.attemptId))))

  for (const row of data.banks) {
    const { bank, progress, assets, attempts, sessions, lastSessionId } = row
    const paths = unique([...assets.map((a) => a.relativePath), ...bank.missingAssets])
    for (const path of paths) check(safePath(path) === path, '备份中的资源路径无效')
    check(categories.has(bank.categoryId) && progress.length === bank.questionCount)
    const keys = unique(progress.map((p) => p.questionKey))
    for (let i = 1; i <= progress.length; i++) check(keys.has(bank.id + '::' + i))
    const rounds = new Map<string, Set<string>>()
    const records = new Map(attempts.map((a) => [a.id, a]))
    for (const s of sessions) {
      check(s.bankId === bank.id && s.cursor < s.items.length)
      rounds.set(s.id, unique(s.items.map((item) => item.questionKey)))
      const submitted = s.status === 'completed' || s.status === 'awaitingSelf'
      check(submitted === (s.submittedAt !== null))
      const pending = s.items.some((i) => i.state === 'pendingSelf')
      if (submitted) check(pending === (s.status === 'awaitingSelf'))
      for (const item of s.items) {
        check(keys.has(item.questionKey))
        if (submitted) check(['graded', 'omitted', 'pendingSelf'].includes(item.state))
        else if (s.mode === 'exam') check(['empty', 'draft'].includes(item.state))
        const a = records.get(item.attemptId)
        check((item.state === 'graded') === !!a && !!a === graded.has(item.attemptId))
        if (a)
          check(
            a.sessionId === s.id &&
              a.questionKey === item.questionKey &&
              JSON.stringify(a.userAnswer) === JSON.stringify(item.answer),
          )
      }
    }
    check(!lastSessionId || rounds.has(lastSessionId))
    for (const shuffled of unique(row.shuffled)) check(rounds.has(shuffled))
    const totals = new Map<string, { count: number; wrong: number; partial: number }>()
    // Prior attempts remain in history when a practice item has been reset.
    for (const a of attempts) {
      check(a.bankId === bank.id && rounds.get(a.sessionId)?.has(a.questionKey))
      const total = totals.get(a.questionKey) ?? { count: 0, wrong: 0, partial: 0 }
      total.count++
      if (a.result !== 'correct') total[a.result]++
      if (a.totalBlanks !== undefined || a.matchedBlanks !== undefined) {
        check(a.totalBlanks && a.matchedBlanks !== undefined && a.matchedBlanks <= a.totalBlanks)
      }
      totals.set(a.questionKey, total)
    }
    for (const p of progress) {
      const total = totals.get(p.questionKey)
      check(
        p.bankId === bank.id &&
          (total?.count ?? 0) === p.attemptCount &&
          (total?.partial ?? 0) === p.partialCount &&
          (total?.wrong ?? 0) === p.wrongCount &&
          (p.lastResult === 'unseen') === !total,
      )
    }
  }
}

const lastSessionKey = (bankId: string) => 'lastSessionId:' + bankId
const rawPath = (bankId: string) => 'banks/' + bankId + '/original.json'
const assetPath = (bankId: string, path: string) => 'banks/' + bankId + '/images/' + path
const checksum = (data: unknown) => hashBlob(new Blob([JSON.stringify(data)]))

async function snapshot(bank: BankRecord) {
  const key = bank.id
  const [original, assets, progress, attempts, sessions, last] = await Promise.all([
    db.originals.get(key),
    db.assetBlobs.where('bankId').equals(key).toArray(),
    db.progress.where('bankId').equals(key).toArray(),
    db.attempts.where('bankId').equals(key).toArray(),
    db.sessions.where('bankId').equals(key).toArray(),
    db.settings.get(lastSessionKey(key)),
  ])
  check(original, '原始题库缺失，请重新导入后再备份')
  const order = await db.settings.bulkGet(sessions.map((s) => 'shuffle:' + s.id))
  const row: Archive = {
    bank: bankInfo.parse(bank),
    rawHash: original.rawHash,
    assets: assets.map(({ relativePath, hash }) => ({ relativePath, hash })),
    progress,
    attempts,
    sessions,
    lastSessionId: last?.value ?? null,
    shuffled: sessions.filter((_, i) => order[i]?.value === 'yes').map((s) => s.id),
  }
  return { row, original, assets }
}

export async function createBackup(full: boolean): Promise<Blob> {
  // Read a single consistent snapshot. No compression or hashing inside Dexie.
  const { data, files } = await db.transaction('r', db.tables, async () => {
    const banks = await db.banks.toArray()
    check(banks.length, '暂无可备份的题库')
    const active = (await db.settings.get('lastActiveBankId'))?.value
    const data: Manifest = {
      format: 'shiti-backup',
      version: 1,
      fingerprintVersion: 1,
      generatedAt: new Date().toISOString(),
      categories: await db.categories.toArray(),
      banks: [],
      lastActiveBankId: banks.find((b) => b.id === active)?.id ?? null,
    }
    const files = new Map<string, Blob>()
    for (const bank of banks) {
      const { row, original, assets } = await snapshot(bank)
      data.banks.push(row)
      if (full) {
        files.set(rawPath(bank.id), original.rawJson)
        for (const a of assets) files.set(assetPath(bank.id, a.relativePath), a.blob)
      }
    }
    return { data, files }
  })
  validateRelations(data)
  const json = new Blob([JSON.stringify({ data, sha256: await checksum(data) })], {
    type: 'application/json',
  })
  check(json.size <= limits.maxFile, '备份进度超过 128 MiB')
  if (!full) return json
  files.set('progress.json', json)
  check(files.size <= limits.maxCount, '完整备份超过 20,000 个文件')
  let size = 0
  const zip = new JSZip()
  for (const [path, file] of files) {
    size += file.size
    check(size <= limits.maxTotal && file.size <= limits.maxFile, '完整备份超过大小限制')
    zip.file(path, await file.arrayBuffer(), { createFolders: false })
  }
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
  check(bytes.byteLength <= limits.maxTotal, '完整备份超过 512 MiB')
  return new Blob([bytes], { type: 'application/zip' })
}

async function parseManifest(file: Blob): Promise<Manifest> {
  check(file.size <= limits.maxFile, '进度备份超过大小限制')
  let raw: unknown
  try {
    raw = JSON.parse(await file.text())
  } catch {
    throw new Error('备份 JSON 不完整或已损坏')
  }
  const envelope = z.object({ data: z.unknown(), sha256: digest }).safeParse(raw)
  check(envelope.success, '请选择拾题生成的进度 JSON 或完整备份 ZIP')
  const { data, sha256 } = envelope.data
  check((await checksum(data)) === sha256, '进度备份校验失败')
  const parsed = manifest.safeParse(data)
  check(parsed.success, '不支持的备份版本或记录格式错误')
  validateRelations(parsed.data)
  return parsed.data
}

async function readOriginal(row: Archive, files: Map<string, Blob>) {
  const { bank } = row
  const input: VirtualFile[] = []
  async function take(path: string, relativePath: string, hash: string) {
    const file = files.get(path)
    check(file && (await hashBlob(file)) === hash, '原始题库或图片缺失，或文件校验失败')
    files.delete(path)
    input.push({ sourceId: bank.id, relativePath, readBlob: async () => file })
  }
  await take(rawPath(bank.id), 'original.json', row.rawHash)
  for (const a of row.assets) await take(assetPath(bank.id, a.relativePath), a.relativePath, a.hash)
  const { bundles, errors } = await parseFiles(input, { allowUnknown: true })
  check(!errors.length && bundles.length === 1, '备份中的原始题库未通过导入校验')
  const bundle = bundles[0]
  const actual = bundle.bank
  const images = new Map(bundle.assets.map((a) => [a.relativePath, a.hash]))
  check(
    actual.contentHash === bank.contentHash &&
      actual.originHash === bank.originHash &&
      actual.questionCount === bank.questionCount &&
      bundle.original.rawHash === row.rawHash &&
      images.size === row.assets.length &&
      row.assets.every((a) => images.get(a.relativePath) === a.hash) &&
      actual.missingAssets.length === bank.missingAssets.length &&
      actual.missingAssets.every((path) => bank.missingAssets.includes(path)),
    '备份题库与清单不符',
  )
  return bundle
}

export interface RestorePlan {
  full: boolean
  entries: {
    id: string
    title: string
    attempts: number
    questions: number
    reason: string
    targets: { id: string; title: string }[]
    action: 'copy' | 'skip'
  }[]
}

// Keep parsed archives and target snapshots out of UI state. Untrusted text
// and renderer choices are never used directly as table names or paths.
interface Preview {
  data: Manifest
  bundles: Map<string, Bundle>
  signatures: Map<string, string>
  eligible: Map<string, Set<string>>
  newBanks: Set<string>
}
const previews = new WeakMap<RestorePlan, Preview>()

function conflict(incoming: Archive, local: Archive, full: boolean) {
  const a = incoming.bank
  const b = local.bank
  if (a.contentHash !== b.contentHash || a.questionCount !== b.questionCount) return '题库内容不同'
  if (a.originHash !== b.originHash) return '原卷作答或分数不同'
  if (
    a.title !== b.title ||
    (a.courseTitle && b.courseTitle && a.courseTitle !== b.courseTitle) ||
    (a.sourceKind !== b.sourceKind && a.sourceKind !== 'manual' && b.sourceKind !== 'manual') ||
    (['courseId', 'paperId'] as const).some(
      (k) => a.sourceRef?.[k] && b.sourceRef?.[k] && a.sourceRef[k] !== b.sourceRef[k],
    )
  )
    return '题库来源不同'
  const hashes = new Map(local.assets.map((asset) => [asset.relativePath, asset.hash]))
  for (const { relativePath, hash } of incoming.assets) {
    const existing = hashes.get(relativePath)
    if (existing && existing !== hash) return '同路径图片内容不同'
    if (!existing && (!full || !b.missingAssets.includes(relativePath))) return '请先导入原题库补齐图片'
  }
  return null
}

export async function previewBackup(blob: Blob): Promise<RestorePlan> {
  const full = (await blob.slice(0, 2).text()) === 'PK'
  const files = full ? await unpackZip(blob, limits) : new Map<string, Blob>()
  const json = full ? files.get('progress.json') : blob
  check(json, '请使用完整备份 ZIP，题库 ZIP 请从导入入口打开')
  files.delete('progress.json')
  const data = await parseManifest(json)
  const bundles = new Map<string, Bundle>()
  if (full) {
    for (const row of data.banks) bundles.set(row.bank.id, await readOriginal(row, files))
    check(files.size === 0, '备份包含清单以外的文件')
  }

  const plan: RestorePlan = { full, entries: [] }
  const eligible = new Map<string, Set<string>>()
  const signatures = new Map<string, string>()
  const newBanks = new Set<string>()
  await db.transaction('r', db.tables, async () => {
    const local = await db.banks.toArray()
    const cache = new Map<string, Archive>()
    for (const row of data.banks) {
      const { bank } = row
      const candidates = local.filter((b) => b.id === bank.id || b.contentHash === bank.contentHash)
      candidates.sort((a, b) => Number(b.id === bank.id) - Number(a.id === bank.id))
      const reasons = new Set<string>()
      const targets: RestorePlan['entries'][number]['targets'] = []
      for (const b of candidates) {
        const current = cache.get(b.id) ?? (await snapshot(b)).row
        cache.set(b.id, current)
        const reason = conflict(row, current, full)
        if (reason) {
          reasons.add(reason)
          continue
        }
        signatures.set(b.id, JSON.stringify(current))
        const title = (b.customTitle || b.title) + ' · ' + current.attempts.length + ' 条记录'
        targets.push({ id: b.id, title })
      }
      eligible.set(bank.id, new Set(targets.map((t) => t.id)))
      if (!candidates.length && full) newBanks.add(bank.id)
      if (!candidates.length) reasons.add(full ? '新增题库' : '未匹配，请先导入原题库')
      if (targets.length > 1) reasons.add('多个兼容实例，请指定目标')
      if (targets.length === 1)
        reasons.add(targets[0].id === bank.id ? '同一实例，默认保留' : '匹配到兼容题库，默认保留')
      if (bank.missingAssets.length) reasons.add('备份缺图 ' + bank.missingAssets.length + ' 张')
      plan.entries.push({
        id: bank.id,
        title: bank.customTitle || bank.title,
        questions: bank.questionCount,
        attempts: row.attempts.length,
        targets,
        reason: [...reasons].join('，'),
        action: !candidates.length && full ? 'copy' : 'skip',
      })
    }
  })
  previews.set(plan, { data, bundles, signatures, eligible, newBanks })
  return plan
}

async function restoreCategories(categories: Category[], selected: Archive[], all: boolean) {
  const empty = (await db.banks.count()) === 0
  const local = await db.categories.toArray()
  const result = new Map<string, string>()
  for (const c of categories) {
    if (!all && !selected.some((row) => row.bank.categoryId === c.id)) continue
    const existing = local.find((candidate) => candidate.id === c.id)
    if (!existing || (empty && all)) {
      await db.categories.put(c)
      result.set(c.id, c.id)
    } else if (existing.name === c.name || c.id === 'manual') {
      result.set(c.id, c.id)
    } else {
      const equivalent = local.find((candidate) => candidate.name === c.name)
      const id = equivalent?.id ?? crypto.randomUUID()
      if (!equivalent) await db.categories.add({ ...c, id })
      result.set(c.id, id)
    }
  }
  return result
}

async function writeHistory(row: Archive, bankId: string) {
  // New IDs also invalidate stale editors when replacing a live session.
  const sessions = new Map(row.sessions.map((s) => [s.id, crypto.randomUUID()]))
  const attempts = new Map(row.attempts.map((a) => [a.id, crypto.randomUUID()]))
  const key = (old: string) => bankId + old.slice(row.bank.id.length)
  await db.progress.bulkAdd(row.progress.map((p) => ({ ...p, bankId, questionKey: key(p.questionKey) })))
  await db.sessions.bulkAdd(
    row.sessions.map((s) => ({
      ...s,
      bankId,
      id: sessions.get(s.id)!,
      items: s.items.map((i) => ({
        ...i,
        questionKey: key(i.questionKey),
        attemptId: attempts.get(i.attemptId) ?? crypto.randomUUID(),
      })),
    })),
  )
  await db.attempts.bulkAdd(
    row.attempts.map((a) => ({
      ...a,
      bankId,
      id: attempts.get(a.id)!,
      sessionId: sessions.get(a.sessionId)!,
      questionKey: key(a.questionKey),
    })),
  )
  await db.settings.bulkPut(
    row.shuffled.map((old) => ({ key: 'shuffle:' + sessions.get(old), value: 'yes' })),
  )
  if (row.lastSessionId) {
    await db.settings.put({ key: lastSessionKey(bankId), value: sessions.get(row.lastSessionId)! })
  } else {
    await db.settings.delete(lastSessionKey(bankId))
  }
}

async function writeCopy(row: Archive, bundle: Bundle, categoryId: string) {
  const id = crypto.randomUUID()
  await db.banks.add({ ...row.bank, id, categoryId, warnings: bundle.bank.warnings })
  await db.originals.add({ ...bundle.original, bankId: id })
  await db.assetBlobs.bulkAdd(bundle.assets.map((a) => ({ ...a, bankId: id })))
  await db.questions.bulkAdd(bundle.questions.map((q) => ({ ...q, bankId: id, key: id + '::' + q.index })))
  return id
}

async function replaceProgress(
  row: Archive,
  existing: BankRecord,
  bundle: Bundle | undefined,
  categoryId: string,
) {
  const { id } = existing
  const { customTitle, sortOrder, favorite, pinned, tags, gradingOptions } = row.bank
  const extra = bundle?.assets.filter((a) => existing.missingAssets.includes(a.relativePath)) ?? []
  const added = new Set(extra.map((a) => a.relativePath))
  await db.assetBlobs.bulkAdd(extra.map((a) => ({ ...a, bankId: id })))
  await db.banks.put({
    ...existing,
    categoryId,
    customTitle,
    sortOrder,
    favorite,
    pinned,
    tags,
    gradingOptions,
    missingAssets: existing.missingAssets.filter((p) => !added.has(p)),
    updatedAt: Date.now(),
  })
  const sessions = await db.sessions.where('bankId').equals(id).primaryKeys()
  await db.settings.bulkDelete(sessions.map((sessionId) => 'shuffle:' + sessionId))
  for (const table of [db.progress, db.sessions, db.attempts]) {
    await table.where('bankId').equals(id).delete()
  }
}

export async function restoreBackup(plan: RestorePlan, choices: Record<string, string> = {}) {
  const preview = previews.get(plan)
  check(preview, '备份预览已过期，请重新选择文件')
  const { data, bundles, signatures, eligible, newBanks } = preview
  const jobs = data.banks
    .map((row) => {
      const { id } = row.bank
      const action = choices[id] ?? (newBanks.has(id) ? 'copy' : 'skip')
      check(
        action === 'skip' || (action === 'copy' ? bundles.has(id) : eligible.get(id)?.has(action)),
        '所选目标与备份不兼容',
      )
      return { row, action }
    })
    .filter((job) => job.action !== 'skip')
  const replacing = jobs.filter((job) => job.action !== 'copy')
  check(new Set(replacing.map((job) => job.action)).size === replacing.length, '同一目标不能被多份题库覆盖')
  const skipped = data.banks.length - jobs.length
  if (jobs.length) {
    await db.transaction('rw', db.tables, async () => {
      const stale = '预览后本地题库或学习记录已变更，请重新预览'
      const local = new Map((await db.banks.toArray()).map((b) => [b.id, b]))
      const hashes = new Set([...local.values()].map((b) => b.contentHash))
      for (const { row } of jobs) {
        if (newBanks.has(row.bank.id)) check(!hashes.has(row.bank.contentHash), stale)
      }
      for (const { action } of replacing) {
        const bank = local.get(action)
        check(bank && JSON.stringify((await snapshot(bank)).row) === signatures.get(action), stale)
      }
      const categories = await restoreCategories(
        data.categories,
        jobs.map((j) => j.row),
        !skipped,
      )
      const mapping = new Map<string, string>()
      for (const { row, action } of jobs) {
        const categoryId = categories.get(row.bank.categoryId)!
        const bundle = bundles.get(row.bank.id)
        let target = action
        if (action === 'copy') target = await writeCopy(row, bundle!, categoryId)
        else await replaceProgress(row, local.get(action)!, bundle, categoryId)
        await writeHistory(row, target)
        mapping.set(row.bank.id, target)
      }
      const active = data.lastActiveBankId && mapping.get(data.lastActiveBankId)
      if (active || !local.size) {
        await db.settings.put({ key: 'lastActiveBankId', value: active || mapping.get(jobs[0].row.bank.id)! })
      }
    })
  }
  previews.delete(plan)
  return { added: jobs.length - replacing.length, replaced: replacing.length, skipped }
}
