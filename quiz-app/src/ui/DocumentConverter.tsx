import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, FileDown, FileUp, ScanText, Sparkles } from 'lucide-react'
import { checkRow, makeDocumentFile, needsConfirmation, type Row } from '../core/documentBank'
import { parseDocument } from '../core/documentParser'
import { readDocument } from '../core/documentRead'
import { reviewBatches } from '../core/documentReview'
import { platform } from '../platform/platform'
import { confirmAction, show } from './ui'
import { DocumentQuestion } from './DocumentQuestion'
import { DocumentReview } from './DocumentReview'
import './documents.css'

const example =
  '一、单选题\n1. 哪种数据结构遵循先进先出原则？\nA. 栈 B. 队列 C. 树 D. 图\n答案：B\n\n二、多选题\n2. 请选择大于 4 的数字。\nA. 1 B. 2 C. 3 D. 4 E. 5 F. 6 G. 7\n答案：EFG'
type Props = {
  initial?: File
  onImport: (file: File) => Promise<boolean>
  dirty: (value: boolean) => void
  close: () => void
}

export function convertDocument(onImport: Props['onImport'], initial?: File) {
  let dirty = false
  return show<void>(
    '文档转题库',
    (close) => (
      <DocumentConverter
        initial={initial}
        onImport={onImport}
        close={close}
        dirty={(v) => {
          dirty = v
        }}
      />
    ),
    async () =>
      !dirty ||
      !!(await confirmAction('退出文档转换？', '尚未保存的原文和校对内容会丢失。', '退出转换', true)),
  )
}

function DocumentConverter({ initial, onImport, dirty, close }: Props) {
  const [source, setSource] = useState('')
  const [title, setTitle] = useState('')
  const [fileName, setFileName] = useState('')
  const [reading, setReading] = useState('')
  const [notices, setNotices] = useState<string[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [rows, setRows] = useState<Row[]>([])
  const [parsed, setParsed] = useState('')
  const [editing, setEditing] = useState(false)
  const [index, setIndex] = useState(0)
  const [filter, setFilter] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const appendAnswers = useRef(false)
  function chooseFile(answers: boolean) {
    appendAnswers.current = answers
    fileInput.current?.click()
  }
  const config = useRef({ endpoint: '', apiKey: '', model: '' })
  const preview = useRef<HTMLDivElement>(null)
  const firstRead = useRef(false)
  useEffect(() => {
    if (initial && !firstRead.current) {
      firstRead.current = true
      void read(initial)
    }
  }, [initial])
  useEffect(() => {
    if (preview.current) preview.current.scrollTop = 0
  }, [index])
  function clear() {
    setError('')
    setMessage('')
  }
  async function read(file: File, append = false) {
    if (reading) return
    if (
      !append &&
      (source.trim() || rows.length) &&
      !(await confirmAction('替换文档？', '替换会清除当前原文、题目和校验记录。', '替换文档'))
    )
      return
    clear()
    setReading('正在提取文字…')
    try {
      const doc = await readDocument(file)
      if (append) {
        const combined =
          source.trimEnd() + '\n\n参考答案\n' + doc.text.replace(/^参考答案[：:]?\s*(?=\n)/, '')
        if (combined.length > 1000000) throw Error('合并后超过 100 万字符，请拆分文档')
        setSource(combined)
        setNotices([...notices, ...doc.warnings])
        setMessage('已在原文末尾追加答案，请核对编号。')
        dirty(true)
        return
      }
      config.current = { endpoint: '', apiKey: '', model: '' }
      setSource(doc.text)
      setTitle(file.name.replace(/\.[^.]+$/, ''))
      setFileName(file.name)
      setNotices(doc.warnings)
      setRows([])
      setParsed('')
      setWarnings([])
      dirty(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setReading('')
    }
  }
  async function parse() {
    clear()
    if (rows.length && source === parsed) {
      setEditing(true)
      return
    }
    if (source.length > 1000000) return setError('请分章转换，每份文档不超过 100 万字符')
    if (
      rows.length &&
      !(await confirmAction('重新解析？', '重新解析会覆盖逐题修改和 AI 校验记录。', '重新解析'))
    )
      return
    try {
      const result = parseDocument(source)
      if (!result.questions.length) return setError('未识别出题目，请用 1.、2. 等题号另起一行。')
      if (result.questions.length > 3000) return setError('一次最多转换 3000 题，请按章节拆分')
      setWarnings(result.warnings)
      setRows(result.questions)
      setParsed(source)
      setIndex(0)
      if (!title.trim()) setTitle('我的题库')
      setFilter(false)
      setEditing(true)
      dirty(true)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const items = rows.map((q, i) => {
    const error = checkRow(q)
    const blocked = !q.skipped && !!(error || needsConfirmation(q))
    const status = q.skipped
      ? '已跳过'
      : error
        ? '需修改'
        : blocked
          ? '待确认'
          : q.review
            ? '已核对'
            : '待校验'
    return { q, i, status, blocked }
  })
  const count = items.filter((x) => !x.q.skipped).length
  const problems = items.filter((x) => x.blocked)
  const pending = items.filter((x) => !x.q.skipped && !x.q.review)
  const ready = count > 0 && title.trim() !== '' && !problems.length && !reading
  const shown = filter && problems.length ? items.filter((x) => x.blocked || x.i === index) : items
  const q = rows[index]
  const alerts = editing ? [...notices, ...warnings] : notices
  function save(row: Row) {
    clear()
    setRows(rows.map((r, i) => (index === i ? row : r)))
    dirty(true)
  }
  async function review() {
    clear()
    try {
      const batches = reviewBatches(pending.map((x) => ({ id: x.i + 1, question: x.q })))
      await show<void>('AI 校验', (done) => (
        <DocumentReview
          batches={batches}
          config={config.current}
          onConfig={(value) => {
            config.current = value
          }}
          close={done}
          accept={(results) => {
            setRows((old) =>
              old.map((r, i) => {
                const review = results.find((v) => v.id === i + 1)
                return review ? { ...r, review, confirmed: review.ok && r.confirmed } : r
              }),
            )
            const issue = results.find((v) => !v.ok)
            if (issue) {
              setIndex(issue.id - 1)
              setFilter(false)
            }
            dirty(true)
          }}
        />
      ))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function finish(importing: boolean) {
    clear()
    setReading('正在检查题库…')
    try {
      const file = await makeDocumentFile(title, rows, importing)
      if (importing) {
        if (
          alerts.length &&
          !(await confirmAction(
            '确认文档提示',
            '共有 ' + alerts.length + ' 条文档提示。请核对题数、图片、公式与答案归属后继续。',
            '已核对，继续',
          ))
        )
          return
        if (await onImport(file)) close()
      } else {
        const result = await platform.saveBlobToUser(file, file.name)
        if (result !== 'cancelled') {
          setMessage(
            result === 'saved'
              ? 'JSON 已保存'
              : result === 'shared'
                ? '已打开系统分享面板'
                : '已请求下载 JSON',
          )
          dirty(false)
        }
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setReading('')
    }
  }
  return (
    <div className="doc-tool">
      {editing && (
        <div className="row wrap doc-top" inert={!!reading}>
          <button
            className="link"
            onClick={() => {
              clear()
              setEditing(false)
            }}
          >
            <ArrowLeft />
            查看原文
          </button>
          <label>
            题库名称
            <input
              maxLength={120}
              value={title}
              onChange={(e) => {
                clear()
                dirty(true)
                setTitle(e.target.value)
              }}
            />
          </label>
          <small>
            保留 {count} / {rows.length} 题 · AI 已查 {count - pending.length} 题
          </small>
        </div>
      )}
      {!!alerts.length && (
        <details className="doc-alerts">
          <summary>文档提示 · {alerts.length} 项，请核对原文</summary>
          {alerts.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </details>
      )}
      {!editing ? (
        <div className="doc-source">
          <input
            type="file"
            hidden
            ref={fileInput}
            accept=".docx,.pdf,.txt,.md"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void read(file, appendAnswers.current)
            }}
          />
          <button
            className="tile doc-drop"
            disabled={!!reading}
            onClick={() => chooseFile(false)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.dataTransfer.files.length === 1) void read(e.dataTransfer.files[0])
              else setError('一次请选择一份文档')
            }}
          >
            <FileUp />
            <span>{fileName || (platform.isMobile ? '选择文档' : '选择或拖入文档')}</span>
            <small>DOCX · 文字版 PDF · TXT · MD　最多 32 MiB</small>
          </button>
          <div className="row">
            <strong>文档原文</strong>
            <span className="spacer" />
            {source.trim() && (
              <button className="link" disabled={!!reading} onClick={() => chooseFile(true)}>
                追加答案文件
              </button>
            )}
            {!source && (
              <button
                className="link"
                disabled={!!reading}
                onClick={() => {
                  setSource(example)
                  setTitle('示例题目')
                  dirty(true)
                  clear()
                }}
              >
                填入示例
              </button>
            )}
            <small>{source.length.toLocaleString()} 字符</small>
          </div>
          <textarea
            aria-label="文档原文"
            disabled={!!reading}
            value={source}
            onChange={(e) => {
              setSource(e.target.value)
              dirty(true)
              clear()
            }}
            placeholder={
              '也可以在此粘贴题目，每题以题号开头。单独的答案表可粘贴到文末，加上“参考答案”标题。\n\n' +
              example
            }
          />
          <small>
            在本机提取文字，不含图片和扫描识别。旧版 DOC 请先另存为 DOCX。检查分栏、换行和题号后再解析。
          </small>
        </div>
      ) : (
        <div className="doc-layout">
          <div className="doc-index" inert={!!reading}>
            <div className="twos">
              <button aria-pressed={!filter} onClick={() => setFilter(false)}>
                全部 {rows.length}
              </button>
              <button
                disabled={!problems.length && !filter}
                aria-pressed={filter}
                onClick={() => {
                  setFilter(true)
                  if (problems.length) setIndex(problems[0].i)
                }}
              >
                需处理 {problems.length}
              </button>
            </div>
            <div className="doc-list">
              {shown.map((x) => (
                <button
                  key={x.i}
                  title={x.q.stem}
                  aria-current={x.i === index ? 'step' : undefined}
                  onClick={() => {
                    clear()
                    setIndex(x.i)
                  }}
                >
                  <span>
                    {x.i + 1}. {x.q.stem || '无题干'}
                  </span>
                  <small className={x.blocked ? 'text-danger' : x.q.review && !x.q.skipped ? 'correct' : ''}>
                    {x.status}
                  </small>
                </button>
              ))}
            </div>
          </div>
          <div className="doc-editor" ref={preview} inert={!!reading}>
            <DocumentQuestion key={index} q={q} save={save} />
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {reading && <p role="status">{reading}</p>}
      <div className="doc-footer row wrap">
        {!editing ? (
          <>
            <small>{message || '本地解析 → 逐题校对 → AI 校验 → 确认导入'}</small>
            <span className="spacer" />
            <button disabled={!!reading || !source.trim()} className="btn primary" onClick={parse}>
              <ScanText />
              {rows.length && source === parsed ? '返回校对' : '解析题目'}
            </button>
          </>
        ) : (
          <>
            <small>
              {message ||
                (!count
                  ? '请至少保留一道题。'
                  : !title.trim()
                    ? '请填写题库名称。'
                    : problems.length
                      ? '需修改或确认 ' + problems.length + ' 题，也可逐题跳过。'
                      : pending.length
                        ? '可先导出 JSON。直接入库需完成 AI 校验。'
                        : '请核对题数和答案，再预览导入。')}
            </small>
            <span className="spacer" />
            <button className="btn" disabled={!ready} onClick={() => finish(false)}>
              <FileDown />
              导出 JSON
            </button>
            {!!pending.length && (
              <button className="btn primary" disabled={!!reading} onClick={review}>
                <Sparkles />
                AI 校验
              </button>
            )}
            <button
              className={'btn ' + (!pending.length ? 'primary' : '')}
              disabled={!ready || !!pending.length}
              onClick={() => finish(true)}
            >
              预览导入
              <ArrowRight />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
