import { Check, Plus, X } from 'lucide-react'
import { checkRow, isChoice, updateRow, type Row } from '../core/documentBank'
import type { DraftQuestion } from '../core/documentParser'
import { IconButton, typeText } from './ui'

const keys = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
function normalizeAnswer(q: Row, answer: string) {
  return isChoice(q.type) ? answer.replace(/[\s、，,；;]/g, '').toUpperCase() : answer
}
export function DocumentQuestion({ q, save }: { q: Row; save: (row: Row) => void }) {
  function edit(patch: Partial<DraftQuestion>) {
    save(updateRow(q, patch))
  }
  const nextKey = [...keys].find((k) => !q.options.some((o) => o.key === k))
  const error = checkRow(q)
  const choice = isChoice(q.type)
  const suggestion = q.review?.suggestedAnswer
  function toggle(key: string) {
    const answer =
      q.type === 'multi' ? (q.answer.includes(key) ? q.answer.replaceAll(key, '') : q.answer + key) : key
    edit({ answer })
  }
  return (
    <div className="doc-question stack">
      <div className="row wrap">
        <strong>
          {q.section && q.section + ' · '}原题 {q.number}
        </strong>
        <span className="spacer" />
        <button className="link" onClick={() => save({ ...q, skipped: !q.skipped })}>
          {q.skipped ? '恢复此题' : '跳过此题'}
        </button>
      </div>
      <details className="doc-raw">
        <summary>对照原文</summary>
        <pre>{q.raw}</pre>
      </details>
      {q.skipped ? (
        <p className="muted">此题不会发送给 AI，也不会写入 JSON 或题库。</p>
      ) : (
        <>
          {q.review?.ok && q.review.note && <p className="muted">AI 备注　{q.review.note}</p>}
          {error && <p className="warning">{error}</p>}
          {(q.warnings.length > 0 || q.review?.ok === false) && (
            <div className="doc-notes stack">
              {q.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
              {q.review && !q.review.ok && (
                <div>
                  <b>AI 提醒　</b>
                  {q.review.note}
                </div>
              )}
              {suggestion && (
                <div>
                  建议答案　{suggestion}{' '}
                  <button className="link" onClick={() => edit({ answer: normalizeAnswer(q, suggestion) })}>
                    采用建议（需复查）
                  </button>
                </div>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={!!q.confirmed}
                  disabled={!!error}
                  onChange={(e) => save({ ...q, confirmed: e.target.checked })}
                />
                我已核对原文，保留当前内容
              </label>
            </div>
          )}
          <div className="row wrap">
            <label>
              题型
              <select
                value={q.type}
                onChange={(e) => {
                  const type = e.target.value as Row['type']
                  edit({
                    type,
                    options:
                      type === 'judge' && !q.options.length
                        ? [
                            { key: 'A', text: '正确' },
                            { key: 'B', text: '错误' },
                          ]
                        : q.options,
                  })
                }}
              >
                {(['single', 'multi', 'judge', 'fill', 'short'] as const).map((t) => (
                  <option key={t} value={t}>
                    {typeText[t]}
                  </option>
                ))}
              </select>
            </label>
            {choice && (
              <label className="doc-key">
                正确答案
                <input
                  value={q.answer}
                  onChange={(e) => edit({ answer: normalizeAnswer(q, e.target.value) })}
                  placeholder={q.type === 'multi' ? '如 AEF' : '如 B'}
                />
              </label>
            )}
          </div>
          <label className="doc-field">
            题干
            <textarea rows={2} value={q.stem} onChange={(e) => edit({ stem: e.target.value })} />
          </label>
          {(choice || !!q.options.length) && (
            <div className="doc-options">
              <div className="row wrap">
                <b>选项</b>
                <small>点击字母设置正确答案</small>
                <span className="spacer" />
                {choice && nextKey && (
                  <button
                    className="link"
                    onClick={() =>
                      edit({
                        options: [...q.options, { key: nextKey, text: '' }].sort((a, b) =>
                          a.key.localeCompare(b.key),
                        ),
                      })
                    }
                  >
                    <Plus />
                    添加选项
                  </button>
                )}
              </div>
              {q.options.map(({ key, text }, i) => (
                <div key={i} className="row">
                  <button
                    disabled={!choice}
                    aria-label={'答案 ' + key}
                    aria-pressed={choice && q.answer.includes(key)}
                    onClick={() => toggle(key)}
                  >
                    {key}
                    {choice && q.answer.includes(key) && <Check />}
                  </button>
                  <textarea
                    aria-label={'选项 ' + key}
                    rows={1}
                    value={text}
                    onChange={(e) =>
                      edit({
                        options: q.options.map((o, j) => (j === i ? { key, text: e.target.value } : o)),
                      })
                    }
                  />
                  <IconButton
                    title={'删除选项 ' + key}
                    onClick={() => edit({ options: q.options.filter((_, j) => i !== j) })}
                  >
                    <X />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          {!choice && (
            <label className="doc-field">
              参考答案{q.type === 'fill' && <small>每空用 | 隔开，同一空的多个可选答案用分号隔开</small>}
              <textarea rows={3} value={q.answer} onChange={(e) => edit({ answer: e.target.value })} />
            </label>
          )}
          <label className="doc-field">
            解析（可选）
            <textarea rows={2} value={q.analysis} onChange={(e) => edit({ analysis: e.target.value })} />
          </label>
        </>
      )}
    </div>
  )
}
