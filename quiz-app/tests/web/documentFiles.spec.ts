import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

// In Word, the question and option labels belong to the list definition, not the text.
async function wordFile() {
  const zip = new JSZip()
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const rel = (kind: string, path: string) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${path}"/></Relationships>`
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  </Types>`,
  )
  zip.file('_rels/.rels', rel('officeDocument', 'word/document.xml'))
  zip.file('word/_rels/document.xml.rels', rel('numbering', 'numbering.xml'))
  zip.file(
    'word/numbering.xml',
    `<w:numbering xmlns:w="${ns}">
    <w:abstractNum w:abstractNumId="0">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="%2."/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  </w:numbering>`,
  )
  const item = (level: number, text: string) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${ns}"><w:body>
    ${item(0, '一加一等于几？')}${item(1, '一')}${item(1, '二')}
    <w:p><w:r><w:t>答案：B</w:t></w:r></w:p>
  </w:body></w:document>`,
  )
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

// ASCII-only stream so every xref offset is also its character offset.
function pdfFile() {
  const stream = 'BT /F1 12 Tf 40 700 Td 20 TL (1. What is 1+1? \\(B\\)) Tj T* (A. 1) Tj T* (B. 2) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]
  let data = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = data.length
    data += `${i + 1} 0 obj\n${object}\nendobj\n`
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  return Buffer.from(
    data +
      `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`,
  )
}

async function convert(page: Page, name: string, mimeType: string, buffer: Buffer, original: RegExp) {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.goto('/')
  await click('导入题库')
  await click('文档转题库')
  await page.locator('input[type=file]').setInputFiles({ name, mimeType, buffer })
  await expect(page.getByRole('textbox', { name: '文档原文' })).toHaveValue(original)
  await click('解析题目')
  const download = page.waitForEvent('download')
  await click('导出 JSON')
  const result = await download
  expect(result.suggestedFilename()).toMatch(/\.json$/)
  const bank = JSON.parse(await readFile(await result.path(), 'utf8'))
  expect(bank.meta).toMatchObject({ schema_version: '1.1.0', total_questions: 1 })
  expect(bank.questions).toHaveLength(1)
  return bank.questions[0]
}

test('Word 自动编号转换为题号与选项键', async ({ page }) => {
  const q = await convert(
    page,
    '自动编号.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    await wordFile(),
    /1\. 一加一等于几？\nA\. 一\nB\. 二/,
  )
  expect(q).toMatchObject({
    type: 'single',
    stem: '一加一等于几？',
    correct_answer: 'B',
    options: [
      { key: 'A', text: '一' },
      { key: 'B', text: '二' },
    ],
  })
})
test('文字 PDF 识别内嵌答案，导出的题干不含答案', async ({ page }) => {
  const q = await convert(page, 'math.pdf', 'application/pdf', pdfFile(), /What is 1\+1\? \(B\)/)
  expect(q).toMatchObject({
    type: 'single',
    correct_answer: 'B',
    options: [
      { key: 'A', text: '1' },
      { key: 'B', text: '2' },
    ],
  })
  expect(q.stem).toContain('What is 1+1?')
  expect(q.stem).not.toContain('B')
})
test('TXT 保留七选项多选题和文末答案', async ({ page }) => {
  const text = '1. 选择大于 4 的数字。\nA. 1 B. 2 C. 3 D. 4 E. 5 F. 6 G. 7\n参考答案\n1. EFG'
  const q = await convert(page, '七选项.txt', 'text/plain', Buffer.from(text), /G\. 7/)
  expect(q).toMatchObject({ type: 'multi', correct_answer: ['E', 'F', 'G'] })
  expect(q.options).toHaveLength(7)
  expect(q.options[6]).toEqual({ key: 'G', text: '7' })
})

test('拖入题目，再追加独立的答案文件，按题号匹配', async ({ page }) => {
  await page.goto('/')
  await page.locator('.card').waitFor()
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['1. 甲 A.壹 B.贰\n2. 乙 A.壹 B.贰'], '题单.txt', { type: 'text/plain' }))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer }))
  })
  await expect(page.getByLabel('文档原文')).toHaveValue(/1. 甲/)
  const pending = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '追加答案文件' }).click()
  await (
    await pending
  ).setFiles({ name: '参考答案.txt', mimeType: 'text/plain', buffer: Buffer.from('2.B 1.A') })
  await expect(page.getByLabel('文档原文')).toHaveValue(/参考答案\n2.B 1.A/)
  await page.getByRole('button', { name: '解析题目' }).click()
  await expect(page.getByLabel('正确答案', { exact: true })).toHaveValue('A')
  await page.locator('.doc-list button').last().click()
  await expect(page.getByLabel('正确答案', { exact: true })).toHaveValue('B')
})
