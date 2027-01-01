import { useEffect, useRef, useState } from 'react'
import { Copy, Send } from 'lucide-react'
import { readVerdicts, type Batch, type Verdict } from '../core/documentReview'
import { requestReview, chatEndpoint, type ReviewConfig } from '../platform/review'

interface Props {
  batches: Batch[]
  config: ReviewConfig
  onConfig: (next: ReviewConfig) => void
  accept: (result: Verdict[]) => void
  close: () => void
}

export function DocumentReview({ batches, config, onConfig, accept, close }: Props) {
  const [manual, setManual] = useState(false)
  const [settings, setSettings] = useState(config)
  const [index, setIndex] = useState(0)
  const [paste, setPaste] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [copied, setCopied] = useState(false)
  const request = useRef<AbortController | null>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  const batch = batches[index]
  const total = batches.slice(index).reduce((n, b) => n + b.ids.length, 0)
  let address = ''
  try {
    address = chatEndpoint(settings.endpoint)
  } catch {
    /* Display the validation message on submit. */
  }
  function change(fields: Partial<ReviewConfig>) {
    const next = { ...settings, ...fields }
    setSettings(next)
    // Keep credentials only for rechecking drafts within the open converter.
    onConfig(next)
    setError('')
  }
  function receive(text: string, i: number) {
    accept(readVerdicts(text, batches[i]))
    if (i + 1 === batches.length) {
      close()
      return
    }
    setIndex(i + 1)
    setCopied(false)
    setPaste('')
    setError('')
  }
  async function send() {
    const controller = new AbortController()
    request.current = controller
    setRunning(true)
    setError('')
    try {
      for (let i = index; i < batches.length; i++) {
        const result = await requestReview(settings, batches[i].prompt, controller.signal)
        if (controller.signal.aborted) return
        receive(result, i)
      }
    } catch (e) {
      if (!controller.signal.aborted) setError('本批未通过。' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setRunning(false)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(batch.prompt)
      setCopied(true)
    } catch {
      promptRef.current?.select()
      setError('已选中提示词，请按 Ctrl+C 复制。')
    }
  }
  return (
    <div className="doc-ai stack">
      <div className="twos">
        <button
          className={'btn ' + (!manual ? 'selected' : '')}
          aria-pressed={!manual}
          disabled={running}
          onClick={() => {
            setManual(false)
            setError('')
          }}
        >
          连接模型
        </button>
        <button
          className={'btn ' + (manual ? 'selected' : '')}
          aria-pressed={manual}
          disabled={running}
          onClick={() => {
            setManual(true)
            setError('')
          }}
        >
          手动粘贴
        </button>
      </div>
      <div className="row">
        <strong>
          第 {index + 1} / {batches.length} 批
        </strong>
        <span className="spacer" />
        <small>
          本批 {batch.ids.length} 题 · 剩余 {total} 题
        </small>
      </div>
      {manual ? (
        <>
          <p>复制本批提示词，交给你选择的 AI。保留此窗口，将完整回复粘贴到下方。</p>
          <textarea ref={promptRef} aria-label="校验提示词" value={batch.prompt} rows={5} readOnly />
          <button className="btn" onClick={copy}>
            <Copy />
            {copied ? '已复制' : '复制提示词'}
          </button>
          <textarea
            aria-label="AI 校验结果"
            rows={5}
            placeholder="粘贴 AI 返回的 JSON"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
        </>
      ) : (
        <>
          <label>
            接口地址
            <input
              autoComplete="off"
              type="url"
              disabled={running}
              placeholder="https://服务地址/v1"
              value={settings.endpoint}
              onChange={(e) => change({ endpoint: e.target.value, apiKey: '' })}
            />
          </label>
          <label>
            模型名称
            <input
              autoComplete="off"
              disabled={running}
              value={settings.model}
              onChange={(e) => change({ model: e.target.value })}
              placeholder="填写服务商提供的模型 ID"
            />
          </label>
          <label>
            API 密钥
            <input
              type="password"
              autoComplete="off"
              disabled={running}
              value={settings.apiKey}
              onChange={(e) => change({ apiKey: e.target.value })}
              placeholder="本机免密服务可留空"
            />
          </label>
          <small>
            使用兼容 OpenAI 的 Chat Completions 接口。密钥仅在本次转换期间保留。更改地址会清空密钥。
          </small>
          <p className="warning">
            点击发送后，剩余 {total} 题的原文、题干、选项、答案和解析将分批发送至 {address || '你填写的服务'}
            。可能产生费用，请先检查敏感信息。
          </p>
          <details>
            <summary>查看本批发送内容</summary>
            <textarea readOnly aria-label="本批发送内容" rows={6} value={batch.prompt} />
          </details>
        </>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="btn" onClick={close}>
          {running ? '停止后续批次' : '返回校对'}
        </button>
        {manual ? (
          <button
            className="btn primary"
            disabled={!paste.trim()}
            onClick={() => {
              try {
                receive(paste, index)
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            核验本批结果
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={running || !settings.endpoint.trim() || !settings.model.trim()}
            onClick={send}
          >
            <Send />
            {running ? '校验中…' : '发送并校验'}
          </button>
        )}
      </div>
    </div>
  )
}
