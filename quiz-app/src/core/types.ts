export type QuestionType = 'single' | 'multi' | 'judge' | 'fill' | 'short' | 'unknown'
export type SourceKind = 'work' | 'exam' | 'manual'
export type GradeResult = 'correct' | 'partial' | 'wrong'
export type PracticeMode = 'practice' | 'exam'
export type Answer = string | string[]
export type GradingOptions = { ignoreCase: boolean; ignoreSpaces: boolean }
export type GradingRule =
  | { kind: 'choice'; keys: string[] }
  | { kind: 'fill'; alternatives: string[][] }
  | { kind: 'self'; reason: string }

export interface QuestionItem {
  key: string
  bankId: string
  index: number
  type: QuestionType
  stem: string
  options: { key: string; text: string }[]
  correctAnswer: Answer // 展示使用的参考答案
  grading: GradingRule // 判分专用，不从界面文字反推
  analysis: string | null
  maxScore: number | null
  originScore: number | null
  originUserAnswer: Answer
  originIsCorrect: boolean | null
  assetPaths: string[]
  criticalAssets: string[]
  warnings: string[]
}

export interface Category {
  id: string
  name: string
  color?: string
  sortOrder: number
  collapsed: boolean
}

export interface BankRecord {
  id: string
  title: string
  customTitle?: string
  courseTitle: string | null
  sourceKind: SourceKind
  sourceRef?: { courseId?: string; paperId?: string }
  fingerprintVersion: number
  categoryId: string
  sortOrder: number
  tags: string[]
  pinned: boolean
  favorite: boolean
  importedAt: number
  updatedAt: number
  sourceFileName: string
  contentHash: string // 题目、选项和标准答案，见 6.3
  originHash: string // 原卷作答、原卷分数与对错
  missingAssets: string[]
  gradingOptions: GradingOptions
  questionCount: number
  warnings: string[]
}

export interface QuestionProgress {
  questionKey: string
  bankId: string
  attemptCount: number
  wrongCount: number // 仅 wrong，半对另计
  partialCount: number
  currentStreak: number
  lastResult: 'unseen' | GradeResult
  lastUserAnswer: Answer | null
  lastPracticedAt: number | null
  manual: 'auto' | 'include' | 'exclude'
  everAddedManually: boolean // 手动移出后仍能回看历史来源
  mastered: boolean
  dueOn: string | null // 本地日历日 YYYY-MM-DD
  isFavorite: boolean
  note: string
}

export interface SessionItem {
  questionKey: string
  attemptId: string // 本次作答固定 UUID，显式重做才换
  answer: Answer | null
  flagged: boolean
  state: 'empty' | 'draft' | 'pendingSelf' | 'graded' | 'omitted'
}

export interface Session {
  id: string
  bankId: string
  mode: PracticeMode
  source: 'all' | 'unseen' | 'mistakes' | 'today' | 'favorites' | 'custom'
  items: SessionItem[] // 已排好顺序的快照，包含草稿
  cursor: number // 数组下标，从 0 起
  gradingOptions: GradingOptions
  status: 'active' | 'awaitingSelf' | 'completed' | 'abandoned'
  revision: number
  updatedAt: number
  submittedAt: number | null
}

export interface Attempt {
  id: string // 等于 SessionItem.attemptId
  bankId: string
  questionKey: string
  sessionId: string
  result: GradeResult
  userAnswer: Answer
  gradedBy: 'auto' | 'self'
  matchedBlanks?: number
  totalBlanks?: number
  createdAt: number
}

export interface VirtualFile {
  sourceId: string
  relativePath: string
  readBlob(): Promise<Blob>
}

export interface AssetRecord {
  bankId: string
  relativePath: string
  blob: Blob
  hash: string
}

export interface Bundle {
  bank: BankRecord
  questions: QuestionItem[]
  original: { bankId: string; rawJson: Blob; rawHash: string }
  assets: AssetRecord[]
}
