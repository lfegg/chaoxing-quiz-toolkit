import { expect, test } from '@playwright/test'

type ManifestIcon = { src: string; sizes: string; type: string; purpose: string }
type WebManifest = {
  name: string
  short_name: string
  start_url: string
  scope: string
  display: string
  icons: ManifestIcon[]
}

test('manifest 声明独立窗口并带齐可安装图标', async ({ page, request }) => {
  await page.goto('/')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', './manifest.webmanifest')
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    'href',
    './icons/apple-touch-icon.png',
  )
  const response = await request.get('/manifest.webmanifest')
  expect(response.ok()).toBe(true)
  const manifest = (await response.json()) as WebManifest
  expect(manifest).toMatchObject({
    name: '拾题 · 本地刷题工作台',
    short_name: '拾题',
    start_url: './',
    scope: './',
    display: 'standalone',
  })
  for (const size of ['192x192', '512x512']) {
    expect(manifest.icons.some((icon) => icon.sizes === size && icon.purpose === 'any')).toBe(true)
    expect(manifest.icons.some((icon) => icon.sizes === size && icon.purpose === 'maskable')).toBe(true)
  }
  for (const icon of manifest.icons) {
    expect(icon.type).toBe('image/png')
    const image = await request.get('/' + icon.src)
    expect(image.ok(), icon.src).toBe(true)
    expect(image.headers()['content-type']).toContain('image/png')
  }
})

test('浏览器安装事件弹出安装按钮，安装后不再显示横幅', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>
      userChoice: Promise<{ outcome: 'accepted' }>
    }
    event.prompt = async () => {
      ;(window as unknown as { __installPrompted?: boolean }).__installPrompted = true
    }
    event.userChoice = Promise.resolve({ outcome: 'accepted' as const })
    window.dispatchEvent(event)
  })
  const banner = page.getByRole('region', { name: '安装拾题' })
  await expect(banner).toBeVisible()
  await banner.getByRole('button', { name: '安装', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __installPrompted?: boolean }).__installPrompted))
    .toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
  await expect(banner).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '拾题已安装到本机' })).toBeVisible()
})

test.describe('手机浏览器', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('隐藏文件夹入口，文档导出优先使用系统分享', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', {
        configurable: true,
        value: (data: ShareData) => !!data.files?.length,
      })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: ShareData) => {
          ;(window as unknown as { __shared?: string[] }).__shared = (data.files ?? []).map((f) => f.name)
        },
      })
    })
    await page.goto('/')
    await page.getByRole('button', { name: '切换题库栏' }).click()
    await page.getByRole('button', { name: '导入题库', exact: true }).click()
    const importDialog = page.getByRole('dialog', { name: '导入题库' })
    await expect(importDialog.getByRole('button', { name: /选择 JSON/ })).toBeVisible()
    await expect(importDialog.getByRole('button', { name: /选择文件夹/ })).toHaveCount(0)
    await expect(importDialog).not.toContainText('拖入窗口')
    await importDialog.getByRole('button', { name: /文档转题库/ }).click()

    const converter = page.getByRole('dialog', { name: '文档转题库' })
    await expect(converter).toBeVisible()
    await expect(converter.getByLabel('文档原文')).toHaveCSS('font-size', '16px')
    await converter.getByRole('button', { name: '填入示例' }).click()
    const parse = converter.getByRole('button', { name: '解析题目' })
    expect((await parse.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await parse.click()
    await converter.getByRole('button', { name: '导出 JSON' }).click()
    await expect(converter.getByText('已打开系统分享面板')).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __shared?: string[] }).__shared?.[0] ?? ''))
      .toMatch(/^拾题-示例题目.*\.json$/)
  })

  test('备份面板显示存储状态并可打开安装指引', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: '切换题库栏' }).click()
    await page.getByRole('button', { name: '备份与恢复' }).click()
    const backup = page.getByRole('dialog', { name: '备份与恢复' })
    await expect(backup.getByText(/^存储：/)).toBeVisible()
    await backup.getByRole('button', { name: /安装到手机/ }).click()
    const guide = page.getByRole('dialog', { name: '安装到主屏幕' })
    await expect(guide).toContainText('安装应用')
    await guide.getByRole('button', { name: '知道了' }).click()
    await expect(guide).toHaveCount(0)
  })
})

test.describe('iPhone 安装指引', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  })

  test('Safari 用户可从备份面板打开添加到主屏幕步骤', async ({ page }) => {
    await page.goto('/')
    // 手机上顶部只保留导航图标，安装横幅不占练习空间。
    await expect(page.getByRole('region', { name: '安装拾题' })).toHaveCount(0)
    await page.getByRole('button', { name: '切换题库栏' }).click()
    await page.getByRole('button', { name: '备份与恢复' }).click()
    await page
      .getByRole('dialog', { name: '备份与恢复' })
      .getByRole('button', { name: /安装到手机/ })
      .click()
    const guide = page.getByRole('dialog', { name: '安装到主屏幕' })
    await expect(guide).toContainText('添加到主屏幕')
    await expect(guide).toContainText('微信')
    await guide.getByRole('button', { name: '知道了' }).click()
    await expect(guide).toHaveCount(0)
  })
})

test.describe('生产构建离线', () => {
  test.skip(process.env.QUIZ_PREVIEW !== '1', '需以 QUIZ_PREVIEW=1 预览构建产物运行')

  test('Service Worker 预缓存全部资源，断网后仍可打开题库和文档转换器', async ({ page, context }) => {
    await page.goto('/')
    const state = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
        })
      }
      const keys = await caches.keys()
      const cache = await caches.open(keys.find((key) => key.startsWith('shiti-pwa-'))!)
      return {
        active: registration.active?.state,
        keys,
        urls: (await cache.keys()).map((request) => new URL(request.url).pathname),
      }
    })
    expect(state.active).toBe('activated')
    expect(state.keys).toHaveLength(1)
    expect(state.urls).toContain('/index.html')
    expect(state.urls).toContain('/manifest.webmanifest')
    expect(state.urls.some((url) => url.includes('pdf.worker'))).toBe(true)
    expect(state.urls.some((url) => url.endsWith('.bcmap'))).toBe(true)
    expect(state.urls.some((url) => url.includes('DocumentConverter'))).toBe(true)

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('button', { name: '第 1 题' })).toBeVisible()
    await page.getByRole('button', { name: '导入题库', exact: true }).click()
    await page.getByRole('button', { name: /文档转题库/ }).click()
    await expect(page.getByRole('dialog', { name: '文档转题库' })).toBeVisible()
    await expect(page.getByRole('button', { name: '填入示例' })).toBeVisible()
  })
})
