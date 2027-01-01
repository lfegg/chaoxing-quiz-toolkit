import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const start = async (p: Page, source?: string) => {
  await p.goto('/')
  await button(p, '导入题库').click()
  await button(p, '文档转题库').click()
  if (source) await p.getByLabel('文档原文').fill(source)
  else await button(p, '填入示例').click()
  await button(p, '解析题目').click()
}
function response(prompt: string, flag = 0) {
  const { batch, questions } = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1))
  return {
    batch,
    results: questions.map(({ id }: { id: number }) =>
      id === flag
        ? { id, ok: false, note: '请核对当前选项', suggestedAnswer: 'B' }
        : { id, ok: true, note: '' },
    ),
  }
}
test('手动 AI 复核不接受漏题，编辑后只重查变更题，确认后可练习', async ({ page }) => {
  await start(page)
  await expect(button(page, '预览导入')).toBeDisabled()
  const manual = async () => {
    await button(page, 'AI 校验').click()
    await button(page, '手动粘贴').click()
    return response(await page.getByLabel('校验提示词').inputValue())
  }
  const submit = async (data: unknown) => {
    await page.getByLabel('AI 校验结果').fill(JSON.stringify(data))
    await button(page, '核验本批结果').click()
  }
  const first = await manual()
  await submit({ ...first, results: first.results.slice(1) })
  await expect(page.getByRole('alert')).toContainText('缺少')
  await submit(first)
  await expect(button(page, '预览导入')).toBeEnabled()
  await page.getByRole('textbox', { name: '题干', exact: true }).fill('校对后的题干')
  await expect(button(page, '预览导入')).toBeDisabled()
  const second = await manual()
  expect(second.results.map((v: { id: number }) => v.id)).toEqual([1])
  await submit(first)
  await expect(page.getByRole('alert')).toContainText('批次不符')
  await submit(second)
  await button(page, '预览导入').click()
  await expect(page.getByRole('dialog', { name: '导入预览' })).toContainText('共 2 题')
  await button(page, '取消').click()
  await expect(page.getByRole('textbox', { name: '题干', exact: true })).toHaveValue('校对后的题干')
  await button(page, '预览导入').click()
  await button(page, '确认导入').click()
  await expect(page.locator('.stem')).toContainText('校对后的题干')
  await button(page, '第 2 题').click()
  for (const k of 'EFG') await button(page, '选项 ' + k).click()
  await button(page, '提交答案').click()
  await expect(page.locator('.feedback h3')).toHaveText('答对')
})
test('兼容接口只在主动发送时调用，疑点需确认，跳过题及密钥不外泄', async ({ page }) => {
  const requests: string[] = []
  await page.route('https://review.invalid/**', async (route) => {
    const req = route.request()
    expect(req.url()).toBe('https://review.invalid/v1/chat/completions')
    expect(req.headers()['authorization']).toBe('Bearer mock-key')
    const { model, messages } = req.postDataJSON()
    expect(model).toBe('quiz-test')
    const prompt = messages[0].content
    requests.push(prompt)
    await route.fulfill({
      json: {
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response(prompt, 2)) } }],
      },
    })
  })
  await start(page, '1. 私密题 A.不发送 B.不分享\n2. 下列哪个是偶数？\nA. 1 B. 2\n答案：A')
  await expect(button(page, '导出 JSON')).toBeDisabled()
  await button(page, '跳过此题').click()
  await button(page, 'AI 校验').click()
  await page.getByLabel('接口地址').fill('https://review.invalid/v1')
  await page.getByLabel('模型名称').fill('quiz-test')
  await page.getByLabel('API 密钥').fill('mock-key')
  expect(requests).toHaveLength(0)
  await button(page, '发送并校验').click()
  await expect(page.getByText('请核对当前选项', { exact: false })).toBeVisible()
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toContain('私密题')
  expect(requests[0]).not.toContain('mock-key')
  await expect(page.getByLabel('正确答案', { exact: true })).toHaveValue('A')
  await expect(button(page, '预览导入')).toBeDisabled()
  await page.getByLabel('我已核对原文，保留当前内容').check()
  await expect(button(page, '预览导入')).toBeEnabled()
  const pending = page.waitForEvent('download')
  await button(page, '导出 JSON').click()
  const raw = await readFile(await (await pending).path(), 'utf8')
  expect(raw).not.toMatch(/mock-key|私密题|review.invalid|请核对当前选项/)
  expect(JSON.parse(raw).questions).toMatchObject([{ index: 1, correct_answer: 'A', review: 'manual' }])
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('mock-key')
})

test('接口限流后从失败批次继续，已通过的题不会重复发送', async ({ page }) => {
  const sent: number[][] = []
  await page.route('https://review.invalid/**', async (route) => {
    const message = route.request().postDataJSON().messages[0].content
    const data = response(message)
    sent.push(data.results.map((r: { id: number }) => r.id))
    if (sent.length === 2) return route.fulfill({ status: 429 })
    await route.fulfill({ json: { choices: [{ message: { content: JSON.stringify(data) } }] } })
  })
  await start(page, Array.from({ length: 26 }, (_, i) => i + 1 + '. 甲 A.一 B.二\n答案：B').join('\n'))
  await button(page, 'AI 校验').click()
  await page.getByLabel('接口地址').fill('https://review.invalid')
  await page.getByLabel('模型名称').fill('mock')
  await button(page, '发送并校验').click()
  await expect(page.getByRole('alert')).toContainText('429')
  await button(page, '发送并校验').click()
  await expect(button(page, '预览导入')).toBeEnabled()
  expect(sent.map((ids) => ids.length)).toEqual([12, 12, 12, 2])
  expect(sent[2]).toEqual(sent[1])
  expect([...sent[0], ...sent[2], ...sent[3]]).toEqual(Array.from({ length: 26 }, (_, i) => i + 1))
})
