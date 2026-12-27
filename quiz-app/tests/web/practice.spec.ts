import { expect, test, type Page } from '@playwright/test'
import type { QuestionItem, QuestionProgress, Session } from '../../src/core/types'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const countButton = (page: Page, label: string) => page.getByRole('button', { name: new RegExp('^' + label) })

// Inspect persisted data, independently of React's state. Each test has its own
// browser context, so the only records are the app's built-in examples.
async function saved(page: Page, index = 1) {
  return page.evaluate(async (index) => {
    const read = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const db = await read(indexedDB.open('shiti-quiz'))
    try {
      const tx = db.transaction(['settings', 'sessions', 'progress', 'questions', 'attempts'])
      const setting = async (key: string) => (await read(tx.objectStore('settings').get(key)))?.value
      const bankId = await setting('lastActiveBankId')
      const sessionId = await setting('lastSessionId:' + bankId)
      if (!sessionId) return null
      const s: Session = await read(tx.objectStore('sessions').get(sessionId))
      const key = bankId + '::' + index
      const p: QuestionProgress = await read(tx.objectStore('progress').get(key))
      const q: QuestionItem = await read(tx.objectStore('questions').get(key))
      const attempts = await read(tx.objectStore('attempts').count())
      return {
        mode: s.mode,
        source: s.source,
        status: s.status,
        cursor: s.cursor,
        answer: s.items.find((item) => item.questionKey === key)?.answer,
        count: s.items.length,
        origin: q.originUserAnswer,
        attempts,
        attemptsForQuestion: p.attemptCount,
        wrong: p.wrongCount,
        mastered: p.mastered,
        due: p.dueOn,
        streak: p.currentStreak,
        favorite: p.isFavorite,
      }
    } finally {
      db.close()
    }
  }, index)
}

test.use({ viewport: { width: 1366, height: 860 } })

test('原卷与练习错题去重，刷新后重练，次日复习后掌握', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-17T04:00:00Z'))
  await page.goto('/')
  const tree = page.getByRole('img', { name: '二叉树' })
  await expect(tree).toBeVisible()
  await expect(tree).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => tree.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const pending = countButton(page, '待重练')
  const today = countButton(page, '今日复习')
  await expect(pending).toContainText('3')

  await page.keyboard.press('c')
  await expect.poll(() => saved(page)).toMatchObject({ answer: 'C', attempts: 0 })
  await button(page, '提交答案').click()
  await expect(pending).toContainText('4')
  await expect.poll(() => saved(page)).toMatchObject({ wrong: 1, attempts: 1, origin: '' })
  await page.reload()
  await expect(pending).toContainText('4')
  await pending.click()
  await button(page, '开始练习').click()
  await expect.poll(() => saved(page)).toMatchObject({ source: 'mistakes', count: 4 })
  await expect(tree).toBeVisible()
  await page.keyboard.press('b')
  await button(page, '提交答案').click()
  await expect(today).toContainText('3')
  await expect(pending).toContainText('4')
  await expect.poll(() => saved(page)).toMatchObject({ streak: 1, mastered: false, attempts: 2 })

  await page.clock.setFixedTime(new Date('2026-01-18T04:00:00Z'))
  await page.reload()
  await expect(today).toContainText('4')
  await today.click()
  await button(page, '开始练习').click()
  await expect.poll(() => saved(page)).toMatchObject({ source: 'today', count: 4 })
  await button(page, '第 1 题').click()
  await expect(tree).toBeVisible()
  await button(page, '选项 B').click()
  await button(page, '提交答案').click()
  await expect(pending).toContainText('3')
  await expect
    .poll(() => saved(page))
    .toMatchObject({
      streak: 2,
      mastered: true,
      attemptsForQuestion: 3,
      wrong: 1,
      due: null,
      origin: '',
    })
})

test('自测不提前判题，刷新保留进度，交卷后仅重练本场错题', async ({ page }) => {
  await page.goto('/')
  await button(page, '自测模式').click()
  await button(page, '开始自测 · 20 题').click()
  await expect.poll(() => saved(page)).toMatchObject({ mode: 'exam', status: 'active' })
  await button(page, '选项 B').click()
  await expect.poll(() => saved(page)).toMatchObject({ answer: 'B', attempts: 0 })
  await expect(page.getByText(/中序遍历的顺序为/)).toBeHidden()
  await expect(button(page, '提交答案')).toBeHidden()
  await button(page, '第 2 题').click()
  await expect(page.getByText(/以下哪种数据结构遵循先进先出/).first()).toBeVisible()
  await page.keyboard.press('c')
  await expect.poll(() => saved(page, 2)).toMatchObject({ answer: 'C', cursor: 1, attempts: 0 })
  await page.reload()
  await expect(button(page, '交卷')).toBeVisible()
  await expect(page.getByText(/队列在队尾插入/)).toBeHidden()
  await expect(countButton(page, '待重练')).toBeHidden()
  await expect.poll(() => saved(page, 2)).toMatchObject({ answer: 'C', cursor: 1, attempts: 0 })
  await button(page, '交卷').click()
  await expect(page.getByRole('dialog')).toContainText('18 题未答')
  await button(page, '确认交卷').click()
  const results = page.getByRole('dialog', { name: '自测结果' })
  await expect(results).toContainText('5 / 100')
  await expect
    .poll(() => saved(page, 2))
    .toMatchObject({
      status: 'completed',
      attempts: 2,
      attemptsForQuestion: 1,
      origin: 'A',
      wrong: 1,
    })
  await button(page, '重练本轮错题 · 1').click()
  await expect
    .poll(() => saved(page, 2))
    .toMatchObject({
      mode: 'practice',
      source: 'mistakes',
      count: 1,
      answer: null,
      attempts: 2,
    })
})

test('窄屏用快捷键展开和关闭目录，切题后保留收藏与草稿', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('img', { name: '二叉树' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391)
  const second = button(page, '第 2 题')
  await expect(second).toBeHidden()
  await page.keyboard.press('Control+Alt+b')
  await expect(second).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(second).toBeHidden()
  await page.keyboard.press('Control+Alt+b')
  await second.click()
  await expect(second).toBeHidden()
  await button(page, '选项 B').click()
  await page.keyboard.press('Shift+f')
  const draft = { cursor: 1, favorite: true, answer: 'B', origin: 'A', attempts: 0 }
  await expect.poll(() => saved(page, 2)).toMatchObject(draft)
  await page.reload()
  await expect(button(page, '提交答案')).toBeEnabled()
  await expect.poll(() => saved(page, 2)).toMatchObject(draft)
  await expect(second).toBeHidden()
})
