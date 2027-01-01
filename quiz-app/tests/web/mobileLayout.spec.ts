import { expect, test } from '@playwright/test'

test.describe('手机沉浸布局', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  })

  test('顶部只留图标导航，题目和选项铺满屏幕', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.brand')).toBeHidden()
    await expect(page.locator('.practice-head')).toBeHidden()
    await expect(page.locator('.top .mode-label').first()).toBeHidden()
    await expect(page.locator('.top .focus-toggle')).toBeHidden()
    await expect(page.locator('.pwa-banner.install')).toBeHidden()
    await expect(page.locator('.top button:visible')).toHaveCount(6)
    for (const name of ['切换题库栏', '练习模式', '自测模式', '切换进度栏', '练习记录'])
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()

    const first = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom }
      }
      return {
        innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        top: box('.top'),
        card: box('.card'),
        dock: box('.dock'),
      }
    })
    expect(first.scrollWidth).toBeLessThanOrEqual(first.innerWidth)
    expect(first.top.height).toBeLessThanOrEqual(48)
    expect(first.card.x).toBeLessThanOrEqual(6)
    expect(first.card.width).toBeGreaterThanOrEqual(first.innerWidth - 12)
    expect(first.dock.y - first.card.bottom).toBeGreaterThanOrEqual(0)
    expect(first.dock.y - first.card.bottom).toBeLessThanOrEqual(50)

    await page.getByRole('button', { name: '切换进度栏' }).click()
    await page.getByRole('button', { name: '第 2 题' }).click()
    await expect(page.locator('.stem')).toContainText('FIFO')
    const second = await page.evaluate(() => {
      const choices = [...document.querySelectorAll('.choice')].map((el) => el.getBoundingClientRect())
      const card = document.querySelector('.card')!.getBoundingClientRect()
      return {
        innerWidth,
        cardHeight: card.height,
        choiceWidth: choices[0].width,
        choiceHeights: choices.map((rect) => rect.height),
      }
    })
    expect(second.choiceHeights).toHaveLength(4)
    expect(Math.min(...second.choiceHeights)).toBeGreaterThanOrEqual(100)
    expect(second.choiceWidth).toBeGreaterThanOrEqual(second.innerWidth - 40)
    expect(second.cardHeight).toBeGreaterThan(600)

    await page.getByRole('button', { name: '练习记录' }).click()
    const history = page.getByRole('dialog', { name: '练习记录' })
    await expect(history).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(history).toHaveCount(0)

    await page.setViewportSize({ width: 320, height: 568 })
    const narrow = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const choices = [...document.querySelectorAll('.choice')].map((el) => el.getBoundingClientRect())
      return {
        innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        topHeight: rect('.top').height,
        choiceWidth: choices[0].width,
        cardWidth: rect('.card').width,
      }
    })
    expect(narrow.scrollWidth).toBeLessThanOrEqual(320)
    expect(narrow.topHeight).toBeLessThanOrEqual(48)
    expect(narrow.cardWidth).toBeGreaterThanOrEqual(310)
    expect(narrow.choiceWidth).toBeGreaterThanOrEqual(280)
    await expect(page.getByRole('button', { name: '练习模式', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '切换进度栏', exact: true })).toBeVisible()
  })
})
