import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { unpackZip } from './archive'

const MiB = 1024 * 1024
const maxChars = 1_000_000
function checkLength(length: number) {
  if (length > maxChars) throw Error('文档正文超过 100 万字符，请按章节拆分后再导入')
}

export async function readDocument(file: File): Promise<{ text: string; warnings: string[] }> {
  if (!file.size) throw Error('所选文件为空')
  if (file.size > 32 * MiB) throw Error('单份文档不能超过 32 MiB，请先拆分')
  const warnings = new Set<string>()
  let text: string
  if (/\.docx$/i.test(file.name)) text = await readWord(file, warnings)
  else if (/\.pdf$/i.test(file.name)) text = await readPdf(file, warnings)
  else if (/\.(txt|md)$/i.test(file.name)) text = decodeText(new Uint8Array(await file.arrayBuffer()))
  else throw Error('请选择 DOCX、PDF、TXT 或 MD 文件，旧版 DOC 请先另存为 DOCX')
  text = text.replace(/\r\n?/g, '\n').trim()
  checkLength(text.length)
  if (!text) throw Error('未提取到正文，请确认文档中有可复制的文字')
  if (text.includes('\0')) throw Error('文件含二进制内容，请检查格式或另存为 UTF-8 文本')
  if (/\uFFFD|[\uE000-\uF8FF]/u.test(text)) warnings.add('文档中含异常字符，请对照原文检查乱码和缺字。')
  return { text, warnings: [...warnings] }
}

function decodeText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

async function wordXml(blob: Blob) {
  const xml = await blob.text()
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持带有自定义实体的 Word 文档')
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement
  if (root.localName === 'parsererror' || root.getElementsByTagName('parsererror').length)
    throw Error('DOCX 内部 XML 损坏，请用 Word 重新保存')
  return root
}
function elements(root: Element | undefined, tag: string) {
  return root ? Array.from(root.getElementsByTagNameNS(root.namespaceURI, tag)) : []
}
function attr(el: Element | undefined, name: string) {
  return el?.getAttributeNS(el.namespaceURI, name) ?? el?.getAttribute(name) ?? ''
}
function value(root: Element | undefined, tag: string) {
  return attr(elements(root, tag)[0], 'val')
}

// Word stores list markers separately from the paragraph text. Counters belong
// to a concrete list instance, and a new parent restarts its nested options.
function numbering(root: Element | undefined, styles: Element | undefined, warnings: Set<string>) {
  const styleLists = new Map(
    elements(styles, 'style').map((s) => [attr(s, 'styleId'), elements(s, 'numPr')[0]]),
  )
  const templates = new Map(elements(root, 'abstractNum').map((n) => [attr(n, 'abstractNumId'), n]))
  const lists = new Map(elements(root, 'num').map((n) => [attr(n, 'numId'), n]))
  const counts = new Map<string, number[]>()
  return (paragraph: Element) => {
    const props = elements(paragraph, 'numPr')[0] ?? styleLists.get(value(paragraph, 'pStyle'))
    if (!props) return ''
    const id = value(props, 'numId')
    if (id === '0') return ''
    const depth = Number(value(props, 'ilvl'))
    const list = lists.get(id)
    const template = templates.get(value(list, 'abstractNumId'))
    const level = elements(template, 'lvl').find((l) => Number(attr(l, 'ilvl')) === depth)
    const override = elements(list, 'lvlOverride').find((l) => Number(attr(l, 'ilvl')) === depth)
    const format = value(override, 'numFmt') || value(level, 'numFmt')
    const start = Number(value(override, 'startOverride') || value(level, 'start') || 1)
    if (level && Number.isInteger(depth) && depth >= 0 && depth <= 8 && Number.isSafeInteger(start)) {
      const seq = counts.get(id) ?? []
      const n = (seq[depth] ?? start - 1) + 1
      seq.length = depth + 1
      seq[depth] = n
      counts.set(id, seq)
      if (format === 'decimal') return n + '. '
      if ((format === 'upperLetter' || format === 'lowerLetter') && n >= 1 && n <= 26)
        return String.fromCharCode(64 + n) + '. '
    }
    warnings.add('部分 Word 自动编号无法还原，请检查题号和选项字母。')
    return ''
  }
}

async function readWord(file: File, warnings: Set<string>) {
  const files = await unpackZip(file, { maxFile: 16 * MiB, maxTotal: 64 * MiB, maxCount: 2000 })
  const main = files.get('word/document.xml')
  if (!main) throw Error('无法找到 Word 正文，请检查 DOCX 文件')
  const doc = await wordXml(main)
  const definitions = files.get('word/numbering.xml')
  const styles = files.get('word/styles.xml')
  const prefix = numbering(
    definitions ? await wordXml(definitions) : undefined,
    styles ? await wordXml(styles) : undefined,
    warnings,
  )
  const lines: string[] = []
  if (doc.getElementsByTagNameNS('*', 'oMath').length) warnings.add('Word 公式未转换，请对照原文补全。')
  if (elements(doc, 'tbl').length) warnings.add('Word 表格已按行展开，请核对题号与答案的对应关系。')
  let lastCell: Element | null = null
  for (const p of elements(doc, 'p')) {
    let line = prefix(p)
    for (const el of elements(p, '*')) {
      if (el.localName === 't') line += el.textContent
      if (el.localName === 'tab' && el.parentElement?.localName === 'r') line += '\t'
      if (el.localName === 'br' || el.localName === 'cr') line += '\n'
      if (el.localName === 'drawing' || el.localName === 'pict' || el.localName === 'object')
        warnings.add('Word 图片和嵌入对象未转换，请检查相关题目。')
    }
    const cell = p.parentElement?.localName === 'tc' ? p.parentElement : null
    if (cell && cell !== lastCell && cell.parentElement === lastCell?.parentElement)
      lines[lines.length - 1] += '\t' + line
    else lines.push(line)
    lastCell = cell
  }
  return lines.join('\n')
}

async function readPdf(file: File, warnings: Set<string>) {
  const pdf = await import('pdfjs-dist')
  pdf.GlobalWorkerOptions.workerSrc = workerUrl
  const task = pdf.getDocument({
    data: await file.arrayBuffer(),
    cMapUrl: new URL('./cmaps/', document.baseURI).href,
    useWasm: false,
  })
  try {
    const doc = await task.promise
    if (doc.numPages > 500) throw Error('PDF 超过 500 页，请按章节拆分后导入')
    const pages: string[] = []
    const blank: number[] = []
    let length = 0
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const { items } = await page.getTextContent()
      const viewport = page.getViewport({ scale: 1 })
      let text = '',
        endX = 0,
        lastY = 0
      for (const item of items) {
        if (!('str' in item)) continue
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
        const height = Math.max(1, item.height)
        if (item.str && text && !text.endsWith('\n')) {
          if (Math.abs(y - lastY) > height * 0.55 || x < endX - height) text += '\n'
          else if (x > endX + height * 0.2 && !text.endsWith(' ')) text += ' '
        }
        text += item.str
        if (item.hasEOL) text += '\n'
        endX = x + item.width
        lastY = y
        checkLength(length + text.length)
      }
      page.cleanup()
      length += text.length
      if (!text.trim()) blank.push(i)
      pages.push(text.trim())
    }
    if (blank.length === doc.numPages)
      throw Error('PDF 没有可提取的正文，扫描件请先通过 OCR 转为可搜索的 PDF')
    if (blank.length)
      warnings.add(
        'PDF 第 ' +
          blank.slice(0, 12).join('、') +
          (blank.length > 12 ? ' 等' : '') +
          ' 页未提取到文字，请检查是否为扫描页。',
      )
    warnings.add('PDF 仅提取文字，请核对分栏、图片、公式和跨页内容。')
    return pages.join('\n')
  } catch (e) {
    if (e instanceof Error && e.name === 'PasswordException')
      throw Error('PDF 受密码保护，请选择未加密的文档')
    if (e instanceof Error && e.name === 'InvalidPDFException') throw Error('PDF 损坏或格式不受支持')
    throw e
  } finally {
    await task.destroy()
  }
}
