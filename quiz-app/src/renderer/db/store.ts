import Dexie, { type Table } from 'dexie'
import type {
  AssetRecord,
  Attempt,
  BankRecord,
  Bundle,
  Category,
  QuestionItem,
  QuestionProgress,
  Session,
} from '../../shared/types'

class QuizDatabase extends Dexie {
  declare banks: Table<BankRecord, string>
  declare categories: Table<Category, string>
  declare originals: Table<Bundle['original'], string>
  declare questions: Table<QuestionItem, string>
  declare progress: Table<QuestionProgress, string>
  declare sessions: Table<Session, string>
  declare attempts: Table<Attempt, string>
  declare assetBlobs: Table<AssetRecord, [string, string]>
  declare settings: Table<{ key: string; value: string }, string>

  constructor() {
    super('shiti-quiz')
    this.version(1).stores({
      banks: 'id, categoryId, sortOrder, importedAt, contentHash, title',
      categories: 'id, sortOrder',
      originals: 'bankId',
      questions: 'key, bankId, &[bankId+index], type',
      progress: 'questionKey, bankId, [bankId+lastResult]',
      sessions: 'id, bankId, [bankId+status], updatedAt',
      attempts: 'id, bankId, questionKey, sessionId, createdAt',
      assetBlobs: '[bankId+relativePath], bankId',
      settings: 'key',
    })
  }
}

export const db = new QuizDatabase()

export async function initDB(): Promise<void> {
  await db.open()
  await db.transaction('rw', db.categories, async () => {
    if (!(await db.categories.count())) {
      await db.categories.bulkAdd([
        { id: 'work', name: '作业', color: '#8ba72f', sortOrder: 0, collapsed: false },
        { id: 'exam', name: '考试', color: '#d96b1f', sortOrder: 1, collapsed: false },
        { id: 'mistakes', name: '错题专项', color: '#b84a30', sortOrder: 2, collapsed: false },
        { id: 'manual', name: '未分类', color: '#83857a', sortOrder: 3, collapsed: false },
      ])
    }
  })
}
