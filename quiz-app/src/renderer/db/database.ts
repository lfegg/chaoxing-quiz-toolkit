import { changeProgress, initialProgress, type ProgressChange } from '../../shared/learning'
import type { BankRecord, Bundle, QuestionProgress } from '../../shared/types'
import { db } from './store'

export { db, initDB } from './store'
export { startSession, updateSession, type SessionAction } from './sessions'
export type { ProgressChange }

export interface Duplicate {
  bank: BankRecord
  reason: string
  fillable: number
}

function differentSource(a: BankRecord, b: BankRecord): boolean {
  for (const key of ['courseId', 'paperId'] as const) {
    const left = a.sourceRef?.[key]
    const right = b.sourceRef?.[key]
    if (left && right && left !== right) return true
  }
  return (
    a.title !== b.title ||
    Boolean(a.courseTitle && b.courseTitle && a.courseTitle !== b.courseTitle) ||
    (a.sourceKind !== 'manual' && b.sourceKind !== 'manual' && a.sourceKind !== b.sourceKind)
  )
}

async function compare(bank: BankRecord, incoming: Bundle): Promise<Duplicate> {
  const conflicts: string[] = []
  if (bank.fingerprintVersion !== incoming.bank.fingerprintVersion) conflicts.push('指纹版本不同')
  if (bank.originHash !== incoming.bank.originHash) conflicts.push('原卷作答或得分不同')
  if (differentSource(bank, incoming.bank)) conflicts.push('课程或试卷来源不同')
  const old = await db.assetBlobs.bulkGet(incoming.assets.map((a) => [bank.id, a.relativePath]))
  if (old.some((a, i) => a && a.hash !== incoming.assets[i].hash)) conflicts.push('同路径图片内容不同')
  if (conflicts.length) return { bank, reason: conflicts.join('，'), fillable: 0 }

  const fillable = incoming.assets.filter(
    (a, i) => !old[i] && bank.missingAssets.includes(a.relativePath),
  ).length
  const uncertain = !bank.sourceRef?.paperId || !incoming.bank.sourceRef?.paperId
  const reason = [
    uncertain ? '来源标识不全，请核对题库' : '内容和原卷相同',
    fillable ? `可补齐 ${fillable} 张图片` : '没有可补图片',
  ].join('，')
  return { bank, reason, fillable }
}

export async function inspectBundle(bundle: Bundle): Promise<Duplicate[]> {
  return db.transaction('r', db.banks, db.assetBlobs, async () => {
    const banks = await db.banks.where('contentHash').equals(bundle.bank.contentHash).toArray()
    return Promise.all(banks.map((bank) => compare(bank, bundle)))
  })
}

/** Re-check the user's import decision under the write lock, including earlier items from this batch. */
export async function importBundle(
  bundle: Bundle,
  action: 'add' | 'copy' | 'fill' = 'add',
  targetId?: string,
): Promise<BankRecord> {
  const tables = [db.banks, db.categories, db.assetBlobs, db.originals, db.questions, db.progress]
  return db.transaction('rw', tables, async () => {
    const { bank, questions, assets, original } = bundle
    if (action === 'fill') {
      const target = targetId && (await db.banks.get(targetId))
      if (!target || target.contentHash !== bank.contentHash) throw new Error('补图目标不存在或内容已变更')
      const match = await compare(target, bundle)
      if (!match.fillable) throw new Error(match.reason)
      const additions = assets.filter((a) => target.missingAssets.includes(a.relativePath))
      await db.assetBlobs.bulkAdd(additions.map((a) => ({ ...a, bankId: target.id })))
      const added = new Set(additions.map((a) => a.relativePath))
      target.missingAssets = target.missingAssets.filter((path) => !added.has(path))
      target.updatedAt = Date.now()
      await db.banks.put(target)
      return target
    }
    if (action === 'add' && (await db.banks.where('contentHash').equals(bank.contentHash).count())) {
      throw new Error('已有相同内容的题库，请确认补图、另存或跳过')
    }
    const id = action === 'copy' ? crypto.randomUUID() : bank.id
    const categoryId = (await db.categories.get(bank.categoryId)) ? bank.categoryId : 'manual'
    const sortOrder = ((await db.banks.orderBy('sortOrder').last())?.sortOrder ?? -1) + 1
    const now = Date.now()
    const stored = { ...bank, id, categoryId, sortOrder, importedAt: now, updatedAt: now }
    const rows = questions.map((q) => ({ ...q, bankId: id, key: `${id}::${q.index}` }))
    await db.banks.add(stored)
    await db.originals.add({ ...original, bankId: id })
    await db.assetBlobs.bulkAdd(assets.map((a) => ({ ...a, bankId: id })))
    await db.questions.bulkAdd(rows)
    await db.progress.bulkAdd(rows.map((q) => initialProgress(q, now)))
    return stored
  })
}

export async function editProgress(key: string, change: ProgressChange): Promise<QuestionProgress> {
  return db.transaction('rw', db.progress, db.questions, async () => {
    const q = await db.questions.get(key)
    const p = await db.progress.get(key)
    if (!q || !p) throw new Error('题目已不存在，请重新加载')
    const next = changeProgress(q, p, change)
    await db.progress.put(next)
    return next
  })
}

async function removeBankData(bankId: string) {
  await db.banks.delete(bankId)
  await db.originals.delete(bankId)
  const sessionIds = await db.sessions.where('bankId').equals(bankId).primaryKeys()
  await db.settings.bulkDelete(sessionIds.map((id) => 'shuffle:' + id))
  for (const table of [db.questions, db.progress, db.sessions, db.attempts, db.assetBlobs]) {
    await table.where('bankId').equals(bankId).delete()
  }
  await db.settings.delete(`lastSessionId:${bankId}`)
  if ((await db.settings.get('lastActiveBankId'))?.value === bankId) {
    await db.settings.delete('lastActiveBankId')
  }
}

export async function deleteBank(bankId: string): Promise<void> {
  await db.transaction('rw', db.tables, () => removeBankData(bankId))
}

export async function deleteCategory(id: string, withBanks = false): Promise<void> {
  if (id === 'manual') throw new Error('不能删除默认的未分类分组')
  await db.transaction('rw', db.tables, async () => {
    const banks = db.banks.where('categoryId').equals(id)
    if (withBanks) {
      for (const key of await banks.primaryKeys()) await removeBankData(key)
    } else {
      await banks.modify({ categoryId: 'manual', updatedAt: Date.now() })
    }
    await db.categories.delete(id)
  })
}
