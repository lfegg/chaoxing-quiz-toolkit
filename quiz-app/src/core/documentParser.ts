export type DraftQuestion = {
  number: string
  section: string
  type: 'single' | 'multi' | 'judge' | 'fill' | 'short'
  stem: string
  options: { key: string; text: string }[]
  answer: string
  analysis: string
  raw: string
  warnings: string[]
}

type Kind = DraftQuestion['type']
type Scope = { group: number; chapter: string; heading: string; kind?: Kind }
type Block = { scope: Scope; number: string; source: string[]; body: string[] }
type Entry = { scope: Scope; question: DraftQuestion; answers: string[] }

const width = (s: string) =>
  s.replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
const numberMark =
  /^(?:第\s*(\d{1,5})\s*题[.．、:：]?|[（(【\[](\d{1,5})[】）)\]]|(\d{1,5})(?:[.．](?!\d)|[、)）:：]))\s*/
const typeName =
  /^(?:(?:[一二三四五六七八九十]+|\d{1,2})[.．、]\s*)?[【\[(（]?\s*(单项?选择?题?|多项?选择?题?|不定项选择题|判断题?|填空题?|简答题?|问答题|论述题|选择题)\s*[】\])）]?/
const chapterName = /^第[一二三四五六七八九十百零〇\d]+(?:章|节|单元|部分|篇)/
const tags =
  /[【\[]\s*(答案解析|正确答案|参考答案|答案|解析|解答)\s*[：:]?\s*[】\]][：:]?|(?:^|\s|(?<=[A-Z])(?=解析))(答案解析|正确答案|参考答案|答案|解析|解答|答)\s*[：:]/gm

function kindOf(label: string): Kind | undefined {
  if (label.startsWith('单')) return 'single'
  if (/^(多|不定)/.test(label)) return 'multi'
  if (label.startsWith('判断')) return 'judge'
  if (label.startsWith('填空')) return 'fill'
  if (label !== '选择题') return 'short'
}

// Bracketed letters inside a stem can be answers, not option labels. Prefer
// a sequence starting on a fresh line over an earlier parenthesized letter.
function optionsIn(body: string, q: DraftQuestion) {
  const labels = [...body.matchAll(/(?<![a-zA-Z0-9])(?:[（(]([A-Z])[）)]|([A-Z])[.．、:：)）])/g)]
  const lineStart = (i: number) => i === 0 || body[i - 1] === '\n'
  let first = labels.findIndex((m) => lineStart(m.index) && (m[1] || m[2]) === 'A')
  if (first < 0) first = labels.findIndex((m) => lineStart(m.index))
  if (first < 0)
    first = labels.findIndex(
      (m, i) => (m[1] || m[2]) === 'A' && (labels[i + 1]?.[1] || labels[i + 1]?.[2]) === 'B',
    )
  if (first < 0) return body.trim()
  // A and B may share the stem's line, with the remaining options on the next.
  if (first > 0 && (labels[first][1] || labels[first][2]) !== 'A') {
    const prior = labels.slice(0, first).findLastIndex((m) => (m[1] || m[2]) === 'A')
    if (prior >= 0) first = prior
  }
  const start = labels[first].index
  for (let i = first; i < labels.length; i++) {
    const m = labels[i],
      key = m[1] || m[2]
    const text = body.slice(m.index + m[0].length, labels[i + 1]?.index).trim()
    q.options.push({ key, text })
  }
  if (q.options.some((o, i) => o.key.charCodeAt(0) !== 65 + i))
    q.warnings.push('选项编号不连续或重复，请对照原文')
  return body.slice(0, start).trim()
}

function readBlock({ scope, number, body, source }: Block): Entry {
  const text = body.join('\n').trim()
  const markers = [...text.matchAll(tags)]
  const answers: string[] = []
  const q: DraftQuestion = {
    number,
    section: [scope.chapter, scope.heading].filter(Boolean).join(' / '),
    type: scope.kind ?? 'single',
    stem: '',
    options: [],
    answer: '',
    analysis: '',
    warnings: [],
    raw: source.join('\n'),
  }
  for (const [i, m] of markers.entries()) {
    const value = text.slice(m.index + m[0].length, markers[i + 1]?.index).trim()
    if (/解析|解答/.test(m[1] || m[2])) q.analysis = [q.analysis, value].filter(Boolean).join('\n')
    else if (value) answers.push(value)
  }
  const bodyText = text.slice(0, markers[0]?.index)
  q.stem = scope.kind === 'fill' || scope.kind === 'short' ? bodyText.trim() : optionsIn(bodyText, q)
  const embedded = /[（(]\s*([A-Z](?:[\s,，、]*[A-Z]){0,25}|正确|错误|对|错|√|×|✓|✗)\s*[）)]/g
  const matches = [...q.stem.matchAll(embedded)].filter((m) => {
    const value = m[1].replace(/[\s,，、]/g, '')
    if (truth(value) !== undefined) return true
    const letters = [...value]
    return (
      (scope.kind !== 'single' || letters.length === 1) &&
      new Set(letters).size === letters.length &&
      letters.every((c) => q.options.some((o) => o.key === c))
    )
  })
  if (
    !['short', 'fill'].includes(q.type) &&
    matches.length === 1 &&
    (q.options.length || q.type === 'judge' || truth(matches[0][1]) !== undefined)
  ) {
    answers.push(matches[0][1])
    q.stem =
      q.stem.slice(0, matches[0].index) + '（ ）' + q.stem.slice(matches[0].index + matches[0][0].length)
  } else if (matches.length && q.options.length) q.warnings.push('题干含多处括号，请确认答案')
  return { scope, question: q, answers }
}

function truth(value: string) {
  if (/^(正确|对|是|√|✓|✔|true)$/i.test(value)) return true
  if (/^(错误|错|否|×|✗|✘|false)$/i.test(value)) return false
}

function finish({ question: q, scope, answers }: Entry) {
  if (!scope.kind) {
    if (!q.options.length && truth(answers[0] || '') !== undefined) q.type = 'judge'
    else if (!q.options.length && /_{2,}/.test(q.stem)) q.type = 'fill'
    else if (!q.options.length && !/^[A-Za-z]{1,7}$/.test(answers[0] || '')) q.type = 'short'
  }
  if (q.type === 'judge' && !q.options.length)
    q.options = [
      { key: 'A', text: '正确' },
      { key: 'B', text: '错误' },
    ]
  const normalized = answers.map((value) => {
    if (q.type === 'short') return value
    if (q.type === 'fill') {
      const count = q.stem.match(/_{2,}/g)?.length
      const parts = value.split(/[;；]/)
      return parts.length === count ? parts.join('|') : value
    }
    if (/^[A-Za-z]$/.test(value) && q.options.some((o) => o.key === value.toUpperCase()))
      return value.toUpperCase()
    const exact = q.options.filter((o) => o.text === value)
    if (exact.length === 1) return exact[0].key
    const mark = truth(value)
    if (mark !== undefined) {
      const matching = q.options.filter((o) => truth(o.text) === mark)
      if (matching.length === 1) return matching[0].key
    }
    return value.replace(/[()（）\s，、,。;；]/g, '').toUpperCase()
  })
  const values = new Set(
    normalized.map((s) => (q.options.length && /^[A-Z]+$/.test(s) ? s.split('').sort().join('') : s)),
  )
  if (values.size > 1) q.warnings.push('原文有多个冲突答案，请确认')
  else q.answer = normalized[0] || ''
  if (!scope.kind && q.type === 'single' && /^[A-Z]{2,}$/.test(q.answer)) q.type = 'multi'
  if (q.type === 'fill') {
    const blanks = q.stem.match(/_{2,}/g)?.length
    if (blanks && q.answer && blanks !== q.answer.split('|').length)
      q.warnings.push('填空数量与答案不符，请用 | 分隔各空')
  }
  return q
}

function chapterId(name: string) {
  return name.match(chapterName)?.[0]
}

function applyAnswers(entries: Entry[], lines: { text: string; scope: Scope }[], warnings: string[]) {
  const lookup = new Map<string, Entry[]>()
  for (const e of entries) {
    const n = e.scope.group + ':' + e.question.number
    if (!lookup.has(n)) lookup.set(n, [])
    lookup.get(n)!.push(e)
  }
  for (const { text, scope } of lines) {
    const find = (n: string) => {
      const matches = lookup
        .get(scope.group + ':' + Number(n))
        ?.filter(
          (e) =>
            (!scope.chapter || chapterId(scope.chapter) === chapterId(e.scope.chapter)) &&
            (!scope.kind || !e.scope.kind || scope.kind === e.scope.kind),
        )
      return matches?.length === 1 ? matches[0] : undefined
    }
    const range = text.match(/^(\d{1,5})\s*[-~—–至～]\s*(\d{1,5})[.、:：\s]*([A-Za-z][A-Za-z\s]*)$/)
    if (range) {
      const keys = range[3].replace(/\s/g, '').split('')
      const group = keys.map((_, i) => find(String(Number(range[1]) + i)))
      if (
        keys.length !== Number(range[2]) - Number(range[1]) + 1 ||
        group.some((e) => !e || e.scope.kind === 'multi' || !e.question.options.length)
      ) {
        warnings.push('答案区间无法安全拆分：' + text)
        continue
      }
      group.forEach((e, i) => {
        e!.answers.push(keys[i])
        e!.question.raw +=
          '\n文末答案 ' + range[1] + '-' + range[2] + ' 中第 ' + e!.question.number + ' 题：' + keys[i]
      })
      continue
    }
    const marks = [
      ...text.matchAll(/(?:^|[\s，,；;])(?:第\s*)?(\d{1,5})(?:题|[.．](?!\d)|[、:：)）]|\s+|(?=[A-Z]))/g),
    ]
    if (!marks.length || marks[0].index !== 0) {
      warnings.push('未匹配答案：' + text)
      continue
    }
    for (const [i, m] of marks.entries()) {
      const item = text.slice(m.index, marks[i + 1]?.index).trim()
      const e = find(m[1]),
        value = text.slice(m.index + m[0].length, marks[i + 1]?.index).trim()
      if (!e || !value) {
        warnings.push('题号缺失、重复或答案为空：' + item)
        continue
      }
      const [answer, analysis] = value.split(/(?:[【\[](?:答案)?解析[】\]][:：]?|(?:答案)?解析[:：])/)
      e.answers.push(answer.trim())
      if (analysis && !e.question.analysis) e.question.analysis = analysis.trim()
      e.question.raw += '\n文末答案：' + item
    }
  }
}

export function parseDocument(text: string) {
  const warnings: string[] = [],
    entries: Entry[] = [],
    footer: { text: string; scope: Scope }[] = []
  let scope: Scope = { group: 0, chapter: '', heading: '' }
  let block: Block | undefined
  let inAnswers = false
  let group = 0
  const chapters = new Set<string>()
  function end() {
    if (block) {
      chapters.add(chapterId(block.scope.chapter) || '')
      entries.push(readBlock(block))
    }
    block = undefined
  }
  function changeHeading(chapter: string, heading = '', kind?: Kind) {
    // Never treat a chapter repeated in the answer key as a new question section.
    if (inAnswers && chapter && !chapters.has(chapterId(chapter) || '')) {
      inAnswers = false
      chapters.clear()
      group++
    }
    scope = { group, chapter, heading, kind }
  }
  const lines = text.split(/\r\n?|\n/).filter((line) => line.trim())
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i],
      line = width(raw.trim()).replace(/^#{1,6}\s+/, '')
    const marker = line.match(
      /^(?:【|\[)?(?:参考|标准|正确)?答案(?:汇总|及解析|与解析|表)?(?:】|\])?[：:]?\s*(.*)$/,
    )
    const numbered = /^\d{1,5}(?:[.．](?!\d)|[、:：\s~-]|[A-Z])/
    const nextLine = width(lines[i + 1]?.trim() || '')
    // An answer label may sit on its own line inside a question.
    const inlineAnswer =
      block &&
      marker &&
      !marker[1] &&
      /^(?:正确)?答案[：:]$/.test(line) &&
      (/^[A-Za-z]$/.test(nextLine) ||
        truth(nextLine) !== undefined ||
        (block.scope.kind === 'multi' && /^[A-Za-z][A-Za-z、，, ]+$/.test(nextLine)))
    if (inAnswers && /^题号[:：\s]/.test(line)) {
      const nums = line
        .slice(2)
        .replace(/^[:：]/, '')
        .trim()
        .split(/\s+/)
      const row = nextLine.match(/^(?:参考|正确)?答案[:：\s]+(.+)/)
      const values = row?.[1].trim().split(/\s+/) || []
      if (
        row &&
        nums.every((n) => /^\d{1,5}$/.test(n)) &&
        nums.length === values.length &&
        new Set(nums).size === nums.length &&
        !values.includes('-')
      ) {
        nums.forEach((n, j) => footer.push({ text: n + '.' + values[j], scope }))
      } else warnings.push('答案表题号与答案数量不符或不明确，请核对')
      if (row) i++
      continue
    }
    if (
      marker &&
      !line.startsWith('答案解析') &&
      !inlineAnswer &&
      ((numbered.test(marker[1]) &&
        !(
          /^答案[：:]/.test(line) &&
          (scope.kind === 'fill' || scope.kind === 'short') &&
          /^\d+\s+/.test(marker[1])
        )) ||
        (!marker[1] &&
          (/^(?:参考|标准)?答案(?:汇总|及解析|与解析|表)?[：:]?$/.test(line) || numbered.test(nextLine))))
    ) {
      end()
      inAnswers = true
      scope = { group, chapter: '', heading: '' }
      if (marker[1]) footer.push({ text: marker[1], scope })
      continue
    }
    if (chapterName.test(line)) {
      end()
      changeHeading(line)
      continue
    }
    const heading = line.match(typeName)
    if (heading && /^(?:\s*[（(].*[）)])?[:：]?$/.test(line.slice(heading[0].length))) {
      end()
      changeHeading(scope.chapter, line, kindOf(heading[1]))
      continue
    }
    if (inAnswers) {
      const tail = heading && line.slice(heading[0].length).replace(/^[:：]\s*/, '')
      if (heading && tail && numbered.test(tail)) {
        changeHeading(scope.chapter, heading[0], kindOf(heading[1]))
        footer.push({ text: tail, scope })
      } else footer.push({ text: line, scope })
      continue
    }
    const number = line.match(numberMark)
    if (number) {
      end()
      const rest = line.slice(number[0].length)
      const inline = rest.match(/^[【\[(（]/) ? rest.match(typeName) : null
      const itemScope = inline ? { ...scope, kind: kindOf(inline[1]) } : scope
      block = {
        scope: itemScope,
        number: String(Number(number[1] || number[2] || number[3])),
        source: [raw],
        body: [rest.slice(inline?.[0].length || 0).trim()],
      }
    } else if (block) {
      block.source.push(raw)
      block.body.push(marker && inlineAnswer ? '答案：' : line)
    } else if (/^[A-Z][.、．]/.test(line)) warnings.push('无法归属选项：' + line)
  }
  end()
  applyAnswers(entries, footer, warnings)
  if (!entries.length) warnings.push('未找到带题号的题目，请用 1.、2. 等标记题目起点')
  return { questions: entries.map(finish), warnings }
}
