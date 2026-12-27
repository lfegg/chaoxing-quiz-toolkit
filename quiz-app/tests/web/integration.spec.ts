import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const nth = (p: Page, index: number) => btn(p, `第 ${index} 题`)
const dialog = (p: Page) => p.getByRole('dialog')
async function importData(page: Page, name: string, buffer: Buffer) {
  await btn(page, '导入题库').click()
  const pending = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /选择 JSON/ }).click()
  const picker = await pending
  await picker.setFiles({
    name,
    buffer,
    mimeType: name.endsWith('.zip') ? 'application/zip' : 'application/json',
  })
  await expect(dialog(page)).toContainText('导入预览')
}

test('多选、重做、逐空判分与自评恢复', async ({ page }) => {
  await page.goto('/')
  await nth(page, 9).click()
  await btn(page, '选项 B').click()
  await btn(page, '选项 C').click()
  await btn(page, '提交答案').click()
  await expect(page.locator('.compare')).toContainText('漏选 A、D')
  await expect(page.locator('.compare')).toContainText('错选 C')
  await btn(page, '重做本题').click()
  await expect(btn(page, '提交答案')).toBeDisabled()
  for (const k of ['D', 'B', 'A']) await btn(page, '选项 ' + k).click()
  await btn(page, '提交答案').click()
  await expect(page.locator('.feedback h3')).toHaveText('答对')
  await nth(page, 16).click()
  await page.getByRole('textbox', { name: '第 2 空' }).fill('FIFO')
  await btn(page, '提交答案').click()
  await expect(page.locator('.feedback h3')).toHaveText('半对')
  await nth(page, 19).click()
  await page.getByRole('textbox', { name: '作答' }).fill('测试草稿')
  await btn(page, '显示参考答案').click()
  await expect(btn(page, '部分掌握')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('textbox', { name: '作答' })).toHaveValue('测试草稿')
  await btn(page, '部分掌握').click()
  await expect(page.locator('.feedback h3')).toContainText('半对 · 自评')
  await btn(page, '结束练习').click()
  await btn(page, '确认结束练习').click()
  await expect(dialog(page)).toContainText('10 / 100')
  await expect(dialog(page)).toContainText('未答 17')
})

test('含表格的题库先导入 JSON，再补图，保留笔记并离线判题', async ({ page }) => {
  await page.goto('/')
  const requests: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('example.invalid')) requests.push(req.url())
  })
  const questions = [
    {
      index: 1,
      type: 'judge',
      stem: '公式 $x^2$ 与表格\n\n<table><tr><td colspan="2"><img alt="合成图" src="assets/s.png" onerror="alert(9)"></td></tr></table>\n\n<script>bad()</script>',
      options: [
        { key: 'A', text: '错' },
        { key: 'B', text: '对' },
      ],
      correct_answer: 'A',
      user_answer: 'B',
      is_correct: false,
      analysis: '外部图片 ![禁止](https://example.invalid/bad.png)',
      assets: [{ local_path: 'assets/s.png' }],
    },
  ]
  const raw = Buffer.from(
    JSON.stringify({
      meta: { schema_version: '1.1.0', chapter_title: '合成补图', total_questions: 1 },
      questions,
    }),
  )
  await importData(page, 'paper.json', raw)
  await btn(page, '确认导入').click()
  await expect(page.locator('h1')).toHaveText('合成补图')
  await expect(page.locator('td')).toHaveAttribute('colspan', '2')
  await expect(page.locator('.katex')).toBeVisible()
  await expect(page.locator('article script')).toHaveCount(0)
  await btn(page, '选项 A').click()
  await expect(btn(page, '提交答案')).toBeDisabled()
  await btn(page, '个人笔记').click()
  await page.getByRole('textbox', { name: '个人笔记' }).fill('abc 笔记')
  const zip = new JSZip()
  zip.file('a/paper.json', raw)
  zip.file(
    'a/assets/s.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  await importData(page, 'paper.zip', await zip.generateAsync({ type: 'nodebuffer' }))
  await dialog(page).getByRole('combobox').selectOption({ index: 1 })
  await btn(page, '确认导入').click()
  if (await btn(page, '继续上次').isVisible()) await btn(page, '继续上次').click()
  await expect(page.locator('td img')).toBeVisible()
  await expect(page.locator('td img')).not.toHaveAttribute('onerror', /.+/)
  await page.reload()
  await expect(page.getByRole('textbox', { name: '个人笔记' })).toHaveValue('abc 笔记')
  await expect(page.locator('td img')).toHaveAttribute('src', /^blob:/)
  await page.context().setOffline(true)
  await btn(page, '提交答案').click()
  await expect(page.locator('.feedback h3')).toHaveText('答对')
  await expect(page.locator('.image-missing')).toBeVisible()
  expect(requests).toEqual([])
})

test('题库管理、分类、专注模式和宽度偏好', async ({ page }) => {
  await page.goto('/')
  const rail = page.getByRole('separator', { name: '调整题库栏宽度' })
  await rail.focus()
  await page.keyboard.press('ArrowRight')
  await expect(rail).toHaveAttribute('aria-valuenow', '270')
  await btn(page, '专注模式').click()
  await expect(rail).toBeHidden()
  await btn(page, '退出专注').click()
  await btn(page, '管理分类').click()
  await btn(page, '新建分类').click()
  await page.getByLabel('分类名称').fill('复习计划')
  await btn(page, '新建').click()
  await expect(dialog(page)).toContainText('复习计划')
  await btn(page, '关闭').click()
  await btn(page, '题库设置 数据结构与算法').click()
  await page.getByLabel('题库名称').fill('复习样本')
  await dialog(page).getByRole('combobox').selectOption({ label: '复习计划' })
  await page.getByLabel('收藏题库').check()
  await btn(page, '保存设置').click()
  await expect(page.locator('h1')).toHaveText('复习样本')
  await page.reload()
  await expect(rail).toHaveAttribute('aria-valuenow', '270')
  await expect(page.locator('.group').filter({ hasText: '复习计划' })).toContainText('复习样本')
})

test('自测随机题序与疑问标记跨刷新不变，未自评前不估分', async ({ page }) => {
  await page.goto('/')
  await btn(page, '自测模式').click()
  await page.getByLabel('随机出题').check()
  await page.getByRole('button', { name: /开始自测/ }).click()
  await nth(page, 19).click()
  await btn(page, '标记疑问').click()
  await page.getByRole('textbox', { name: '作答' }).fill('作答')
  await expect(page.locator('.saved')).toHaveText('已保存')
  const order = await page.locator('.matrix button').allTextContents()
  await page.reload()
  await expect(btn(page, '取消疑问')).toBeVisible()
  expect(await page.locator('.matrix button').allTextContents()).toEqual(order)
  await btn(page, '交卷').click()
  await btn(page, '确认交卷').click()
  await expect(dialog(page)).toContainText('继续自评')
  await expect(dialog(page)).not.toContainText('本地估算分')
  await btn(page, '继续自评 · 1 题').click()
  await page.reload()
  await btn(page, '答对').click()
  await expect(dialog(page)).toContainText('5 / 100')
})

test('整课批量包经拖放导入，报告顺序、跳过项、题数及重复识别一致', async ({ page }) => {
  await page.goto('/')
  await expect(btn(page, '导入题库')).toBeVisible()
  const zip = new JSZip()
  // Deliberately make lexical path order the opposite of the report order.
  const items = Array.from({ length: 21 }, (_, i) => {
    const n = i < 19 ? 31 : 30
    const title = '合成卷 ' + (i + 1)
    const path = 21 - i + '/data.json'
    const questions = Array.from({ length: n }, (_, j) => ({
      index: j + 1,
      type: 'single',
      stem: title + ' 第 ' + (j + 1) + ' 题',
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      correct_answer: 'B',
      user_answer: 'A',
      is_correct: false,
    }))
    zip.file(
      path,
      JSON.stringify({
        meta: { schema_version: '1.1.0', chapter_title: title, total_questions: n },
        questions,
      }),
    )
    return { action: 'exported', json: path, order: i + 1, question_count: n, title }
  })
  zip.file(
    'batch_report.json',
    JSON.stringify({
      schema_version: '1.1.0',
      list_kind: 'exam',
      summary: { total_items: 22, exported: 21, failed: 0, skipped_not_reviewed: 1 },
      pagination: { complete: true, expected_pages: 2, loaded_pages: [1, 2], failed_pages: [] },
      items: [...items, { action: 'skipped', order: 22, title: '过期卷', reason: '已过期' }],
    }),
  )
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  const transfer = await page.evaluateHandle((encoded) => {
    const files = new DataTransfer()
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    files.items.add(new File([bytes], 'batch.zip', { type: 'application/zip' }))
    return files
  }, buffer.toString('base64'))
  await page.dispatchEvent('body', 'dragover', { dataTransfer: transfer })
  await expect(page.locator('.cover')).toBeVisible()
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer })
  await expect(dialog(page)).toContainText('识别到 21 份题库，共 649 题')
  await expect(dialog(page)).toContainText('已过期')
  await btn(page, '确认导入').click()
  await expect(dialog(page)).toContainText('已写入 21 份，失败 0 份')
  await btn(page, '完成').click()
  await expect(page.locator('h1')).toHaveText('合成卷 1')
  const exam = page.locator('.group').filter({ hasText: '考试' })
  await expect(exam.locator('.bank')).toHaveCount(21)
  await expect(exam.locator('.bank strong').last()).toHaveText('合成卷 21')
  await page.reload()
  await importData(page, 'batch.zip', buffer)
  await btn(page, '确认导入').click()
  await expect(dialog(page)).toContainText('已写入 0 份，失败 0 份，跳过 21 份')
})
