import { createRequire } from 'node:module'
import JSZip from 'jszip'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { readDocument } from '../../src/core/documentRead'

const file = (name: string, content: BlobPart) => new File([content], name)
async function word(body: string, numbering?: string) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser)
  const zip = new JSZip()
  zip.file('word/document.xml', '<w:document xmlns:w="urn:word"><w:body>' + body + '</w:body></w:document>')
  if (numbering)
    zip.file('word/numbering.xml', '<w:numbering xmlns:w="urn:word">' + numbering + '</w:numbering>')
  return file('题库.docx', await zip.generateAsync({ type: 'arraybuffer' }))
}
afterEach(() => vi.unstubAllGlobals())

describe('本地文档读取', () => {
  it('读取 UTF-8、带 BOM 的 UTF-16 与 GBK，不破坏题号和换行', async () => {
    expect((await readDocument(file('题库.MD', '1. 中文\r\nA. 选项'))).text).toBe('1. 中文\nA. 选项')
    expect((await readDocument(file('题库.txt', new Uint8Array([0xff, 0xfe, 0x2d, 0x4e])))).text).toBe('中')
    expect((await readDocument(file('题库.txt', new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])))).text).toBe('中文')
  })
  it('拒绝空白、非文本、损坏的 ZIP 和缺少正文的 Word', async () => {
    await expect(readDocument(file('空.txt', '  \n '))).rejects.toThrow()
    await expect(readDocument(file('二进制.txt', 'abc\0def'))).rejects.toThrow()
    await expect(readDocument(file('损坏.docx', 'xxx'))).rejects.toThrow()
    await expect(
      readDocument(file('空.docx', await new JSZip().generateAsync({ type: 'arraybuffer' }))),
    ).rejects.toThrow()
    await expect(readDocument(await word('<w:p>'))).rejects.toThrow()
  })
  it('Word 多级自动编号按层级重新开始，保留拆成多个 run 的正文', async () => {
    const item = (level: number, value: string) =>
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="' +
      level +
      '"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>' +
      value +
      '</w:t></w:r></w:p>'
    const doc = await word(
      item(0, '题</w:t></w:r><w:r><w:t>干') +
        item(1, '甲') +
        item(1, '乙') +
        item(0, '第二问') +
        item(1, '丙'),
      '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="upperLetter"/></w:lvl></w:abstractNum><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>',
    )
    expect((await readDocument(doc)).text).toBe('1. 题干\nA. 甲\nB. 乙\n2. 第二问\nA. 丙')
  })
  it('保留 Word 表格单元格和手动换行，提示检查图片', async () => {
    const doc = await word(
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A. 甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B. 乙</w:t><w:br/><w:t>答案：A</w:t><w:drawing/></w:r></w:p></w:tc></w:tr></w:tbl>',
    )
    const result = await readDocument(doc)
    expect(result.text).toMatch(/A\. 甲\s+B\. 乙\n答案：A/)
    expect(result.warnings.join('')).toContain('图片')
  })
})
