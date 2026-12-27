import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CloudUpload,
  Ellipsis,
  FileText,
  Flag,
  Folder,
  FolderCog,
  FolderOpen,
  LayoutGrid,
  List,
  ListFilter,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Star,
  Keyboard,
} from 'lucide-react'
import type { BankRecord, QuestionItem } from '../shared/types'
import { answered, isMistake, isPending, stats } from '../shared/learning'
import { db } from './db/database'
import { IconButton, notify, report, resultText, show, titleOf, typeText } from './ui'
import { act, current, newRound, openBank, useWorkspace, type Context } from './workspace'
import { BackupButton, importDialog } from './transfer'
import { manageBank, manageCategories } from './organize'
import { origin } from './Practice'

type Counts = ReturnType<typeof stats>
function ProgressLine({ c, total }: { c: Counts; total: number }) {
  return (
    <div className="track">
      {(['correct', 'partial', 'wrong'] as const).map((k) => (
        <i key={k} className={k} style={{ width: (100 * c[k]) / total + '%' }} />
      ))}
    </div>
  )
}

export function shortcuts() {
  void show('键盘快捷键', (close) => (
    <>
      {[
        ['选择选项', 'A – Z / 1 – 9'],
        ['提交或前进 · 自测仅前进', 'Enter'],
        ['上一题 / 下一题', '← / →'],
        ['收藏本题', 'Shift + F'],
        ['错题重练', 'Shift + R'],
        ['切换掌握状态', 'Shift + M'],
        ['切换题库栏', 'Ctrl + B'],
        ['切换进度栏', 'Ctrl + Alt + B'],
        ['切换专注模式', 'Ctrl + .'],
      ].map(([label, key]) => (
        <div className="row" key={key}>
          {label}
          <span className="spacer" />
          <kbd>{key}</kbd>
        </div>
      ))}
      <small>Mac 可用 ⌘ 代替 Ctrl。编辑内容时暂停答题快捷键。</small>
      <button className="btn" onClick={() => close()}>
        关闭
      </button>
    </>
  ))
}
interface LibraryProps {
  banks: BankRecord[]
  totals: Map<string, Counts>
  ctx?: Context
  close: () => void
}
export function Library({ banks, totals, ctx, close }: LibraryProps) {
  const cats = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) || []
  const [text, setText] = useState('')
  const [filter, setFilter] = useState('')
  const [target, setTarget] = useState('')
  const matches = banks
    .filter((b) => {
      if (
        ![b.title, b.customTitle, b.courseTitle, b.sourceFileName, ...b.tags]
          .join(' ')
          .toLowerCase()
          .includes(text.trim().toLowerCase())
      )
        return false
      const c = totals.get(b.id)
      return (
        !filter ||
        (filter === 'star'
          ? b.favorite
          : ctx?.exam
            ? true
            : filter === 'todo'
              ? c?.unseen
              : c?.pending.length)
      )
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.sortOrder - b.sortOrder)
  const choose = () => {
    close()
    void importDialog().catch(report)
  }
  return (
    <div className="library">
      <div className="lib-top">
        <div className="row">
          <h2>我的题库</h2>
          <span className="spacer" />
          <IconButton title="管理分类" onClick={() => manageCategories().catch(report)}>
            <FolderCog />
          </IconButton>
        </div>
        <button className="btn primary import" onClick={choose}>
          <Plus />
          导入题库
        </button>
        <div className="search">
          <Search />
          <input
            aria-label="搜索题库"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="搜索题库、标签…"
          />
          <label className={filter ? 'accent' : ''} title="筛选题库">
            <ListFilter />
            <select aria-label="筛选题库" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">全部题库</option>
              <option value="star">收藏的题库</option>
              {!ctx?.exam && (
                <>
                  <option value="todo">未完成</option>
                  <option value="wrong">有待重练题</option>
                </>
              )}
            </select>
          </label>
        </div>
      </div>
      <div className="scroll library-list">
        {(filter || text) && !matches.length && <p className="muted p-3">没有匹配的题库</p>}
        {cats.map((cat) => {
          const list = matches.filter((b) => b.categoryId === cat.id)
          if ((filter || text) && !list.length) return null
          const open = !cat.collapsed || !!text || !!filter
          const FolderIcon = open && list.length ? FolderOpen : Folder
          return (
            <section
              className={'group ' + (target === cat.id ? 'target' : '')}
              key={cat.id}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-shiti-bank')) {
                  e.preventDefault()
                  setTarget(cat.id)
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setTarget('')
              }}
              onDrop={(e) => {
                setTarget('')
                const id = e.dataTransfer.getData('application/x-shiti-bank')
                if (id && banks.some((b) => b.id === id)) {
                  e.preventDefault()
                  void db.banks
                    .update(id, { categoryId: cat.id })
                    .then(() => notify('已移至' + cat.name))
                    .catch(report)
                }
              }}
            >
              <button
                className="category"
                aria-expanded={open}
                onClick={() => db.categories.update(cat.id, { collapsed: open }).catch(report)}
              >
                {open ? <ChevronDown /> : <ChevronRight />}
                <FolderIcon style={{ color: cat.color }} />
                <span>{cat.name}</span>
                <small>{list.length}</small>
              </button>
              {open &&
                list.map((b) => {
                  const c = totals.get(b.id)
                  return (
                    <div
                      key={b.id}
                      className={'bank ' + (ctx?.bank.id === b.id ? 'active' : '')}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-shiti-bank', b.id)
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                    >
                      <button
                        className="bank-info"
                        title={[titleOf(b), ...b.tags].join(' · ')}
                        onClick={() => {
                          close()
                          if (b.id !== ctx?.bank.id) openBank(b.id).catch(report)
                        }}
                      >
                        <div>
                          <FileText />
                          <strong>{titleOf(b)}</strong>
                          {b.pinned && <Pin />}
                          {b.favorite && <Star fill="currentColor" />}
                        </div>
                        {c && !ctx?.exam ? (
                          <>
                            <small>
                              {b.sourceKind === 'exam' ? '考试 · ' : b.sourceKind === 'work' ? '作业 · ' : ''}
                              {c.done} / {b.questionCount} 已做
                              {!!c.pending.length && <span>{c.pending.length} 待练</span>}
                            </small>
                            <ProgressLine c={c} total={b.questionCount} />
                          </>
                        ) : (
                          <small>{b.questionCount} 题</small>
                        )}
                      </button>
                      {!ctx?.exam && (
                        <IconButton
                          title={'题库设置 ' + titleOf(b)}
                          onClick={() => manageBank(b).catch(report)}
                        >
                          <Ellipsis />
                        </IconButton>
                      )}
                    </div>
                  )
                })}
            </section>
          )
        })}
      </div>
      <div className="lib-bottom">
        <button className="dropzone" onClick={choose}>
          <CloudUpload />
          拖拽题库到这里<small>JSON、ZIP 或文件夹</small>
        </button>
        <div className="row">
          <BackupButton />
          <span className="spacer" />
          <IconButton title="键盘快捷键" onClick={shortcuts}>
            <Keyboard />
          </IconButton>
        </div>
      </div>
    </div>
  )
}

function Landscape() {
  return (
    <svg className="landscape" aria-hidden="true" viewBox="0 0 130 84" fill="none">
      <circle cx="88" cy="28" r="17" fill="#ffcb76" />
      <path d="M8 81 70 34l11 6 27-18 28 17v45H8" fill="#dadbff" />
      <path d="M16 84 79 36l24 18 27-12v42" fill="#b6baff" />
      <path d="m21 84 50-39 9-12 12 14 44 30v8" fill="#7f85ee" />
      <path d="M38 84 79 33 64 84" fill="#6267db" />
      <path d="m80 34 13 18-12-5-4 5-4-3-8 4Z" fill="#fafbff" />
      <path d="M80 33V10" stroke="#424696" strokeWidth="2" strokeLinecap="round" />
      <path d="M81 10q5-3 11 0t9-1v11q-4 3-9 0t-11 0Z" fill="#5356e7" />
      <path d="M0 84q15-20 40-12t52-3 49-12v30H0" fill="#a0a5f8" />
      <path d="M35 85q7-17 44-9t60-13v23H35" fill="#666bd8" />
      <path
        d="M15 36h29m-21 0c-1-8 12-11 14-2m65-5h21"
        stroke="white"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}
const summary = (q: QuestionItem) =>
  q.stem
    .replace(/!\[.*?\]\(.*?\)|<img[^>]*>/gi, '[图]')
    .replace(/<[^>]*>|[*`$#]/g, '')
    .slice(0, 28)
export function Navigator({ ctx, close }: { ctx: Context; close: () => void }) {
  const { s, qs, ps, counts: c, exam } = ctx
  const { q } = current(ctx)
  const [tab, pick] = useState('目录')
  const [grouped, toggle] = useState(false)
  const [bySource, groupSources] = useState(false)
  const [kind, filter] = useState('')
  const [incl, hidden] = useState(false)
  const partial = useWorkspace((st) => st.includePartial)
  const active = useRef<HTMLButtonElement>(null)
  const status = new Map(s.items.map((a, i) => [a.questionKey, { ...a, cursor: i }]))
  const inExam = s.mode === 'exam'
  const byKey = new Map(qs.map((v) => [v.key, v]))
  const section = inExam ? '目录' : tab
  const roundMarks = useLiveQuery(async () => {
    if (!inExam || exam) return
    const attempts = await db.attempts.where('sessionId').equals(s.id).toArray()
    return new Map(attempts.map((a) => [a.id, a.result]))
  }, [inExam, exam, s.id])
  const items = inExam
    ? s.items.map((i) => byKey.get(i.questionKey)!)
    : section === '目录'
      ? qs
      : section === '收藏'
        ? c.favorites
        : qs.filter((t) => {
            const p = ps.get(t.key)!
            return (
              (incl ? isMistake(t, p, partial) : isPending(t, p, partial)) &&
              (!kind ||
                (kind === '原卷错题' && t.originIsCorrect === false) ||
                (kind === '练习错题' && (p.wrongCount || (partial && p.partialCount))) ||
                (kind === '顽固错题' && p.wrongCount >= 2) ||
                (kind === '手动加入' && p.everAddedManually))
            )
          })
  function labelFor(t: QuestionItem) {
    if (section !== '错题' || !bySource) return typeText[t.type]
    const p = ps.get(t.key)!
    return [
      t.originIsCorrect === false && '原卷',
      (p.wrongCount > 0 || (partial && p.partialCount > 0)) && '练习',
      p.everAddedManually && '手动',
    ]
      .filter(Boolean)
      .join(' + ')
  }
  const groups = new Map<string, QuestionItem[]>()
  if (grouped && !inExam) {
    for (const t of items) {
      const k = labelFor(t)
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k)!.push(t)
    }
  }
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' })
  }, [q.key, section, grouped, bySource])
  function jump(t: QuestionItem) {
    close()
    const found = status.get(t.key)
    if (found) void act({ type: 'go', cursor: found.cursor })
    else void newRound(ctx, 'practice', 'all', qs, t.index - 1).catch(report)
  }
  function cells(group: QuestionItem[], list = false) {
    return (
      <div className={list ? 'question-list' : 'matrix'}>
        {group.map((t) => {
          const p = ps.get(t.key)!,
            a = status.get(t.key)
          const result = inExam ? (roundMarks?.get(a!.attemptId) ?? 'unseen') : p.lastResult
          const mark = exam ? (answered(a?.answer ?? null) ? 'picked' : 'unseen') : result
          const title = exam
            ? mark === 'picked'
              ? '已答'
              : '未答'
            : (a?.state === 'pendingSelf' ? '待自评' : resultText[result]) +
              ' · ' +
              typeText[t.type] +
              ' · ' +
              summary(t)
          return (
            <div className="cell" key={t.key}>
              <button
                title={title}
                ref={q.key === t.key ? active : null}
                aria-current={q.key === t.key ? 'step' : undefined}
                aria-label={'第 ' + t.index + ' 题'}
                onClick={() => jump(t)}
                className={'number ' + mark}
              >
                <span>{t.index}</span>
                {list && <span>{summary(t)}</span>}
                {exam ? a?.flagged && <Flag /> : p.isFavorite && <Star fill="currentColor" />}
              </button>
              {list && !exam && section === '错题' && (
                <button className="link" onClick={() => origin(t, p)}>
                  错 {p.wrongCount} 次
                </button>
              )}
            </div>
          )
        })}
      </div>
    )
  }
  const practiced = qs.filter((t) => ps.get(t.key)?.lastResult === 'unseen')
  const done = exam ? s.items.filter((i) => answered(i.answer)).length : c.done
  const total = exam ? s.items.length : qs.length
  const exercise = (source: 'today' | 'mistakes' | 'unseen' | 'favorites', questions: QuestionItem[]) => {
    close()
    void newRound(ctx, 'practice', source, questions).catch(report)
  }
  return (
    <div className="navigator">
      <div className="overview">
        <div className="row">
          <h2>{exam ? '自测进度' : '练习进度'}</h2>
          <span className="spacer" />
          <span className="percent">{Math.round((100 * done) / total)}%</span>
        </div>
        <div className="row progress-label">
          {exam ? '已答' : '已做'}{' '}
          <strong>
            {done} / {total}
          </strong>
          <span className="spacer" />
          {exam
            ? '疑问 ' + s.items.filter((i) => i.flagged).length
            : '正确率 ' + (c.accuracy === null ? '—' : +c.accuracy.toFixed(1) + '%')}
        </div>
        {exam ? (
          <div className="track">
            <i className="accent" style={{ width: (100 * done) / total + '%' }} />
          </div>
        ) : (
          <>
            <ProgressLine c={c} total={qs.length} />
            <div className="legend">
              {(['correct', 'partial', 'wrong'] as const).map((k) => (
                <span key={k}>
                  <i className={k} />
                  {resultText[k]} {c[k]}
                </span>
              ))}
            </div>
            <div className="twos quick">
              <button onClick={() => exercise('unseen', practiced)}>
                <CircleDashed />
                未做 <strong>{c.unseen}</strong>
              </button>
              <button onClick={() => exercise('mistakes', c.pending)}>
                <RotateCcw />
                待重练 <strong>{c.pending.length}</strong>
              </button>
            </div>
            <button className="review" onClick={() => exercise('today', c.today)}>
              <Landscape />
              <strong>
                今日复习 <em>{c.today.length}</em>
              </strong>
              <span>
                {c.today.length ? (
                  <>
                    开始复习 <ArrowRight />
                  </>
                ) : c.nextDue ? (
                  '下次 ' + c.nextDue
                ) : (
                  '今日已完成'
                )}
              </span>
            </button>
          </>
        )}
      </div>
      {inExam ? (
        <h2 className="answer-title">本轮答题卡</h2>
      ) : (
        <div className="tabs">
          {['目录', '错题', '收藏'].map((t) => (
            <button key={t} aria-pressed={section === t} onClick={() => pick(t)}>
              {t}
            </button>
          ))}
          <span className="spacer" />
          <IconButton
            title={grouped ? '题号平铺' : '按题型分组'}
            onClick={() => {
              groupSources(false)
              toggle(!grouped)
            }}
          >
            {grouped ? <LayoutGrid /> : <List />}
          </IconButton>
        </div>
      )}
      <div className="scroll directory">
        {section === '错题' && (
          <div className="filters">
            <select value={kind} onChange={(e) => filter(e.target.value)} aria-label="错题来源">
              <option value="">全部来源</option>
              {['原卷错题', '练习错题', '手动加入', '顽固错题'].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <select
              aria-label="错题分组"
              value={grouped ? (bySource ? 'source' : 'type') : 'all'}
              onChange={(e) => {
                toggle(e.target.value !== 'all')
                groupSources(e.target.value === 'source')
              }}
            >
              <option value="all">按题号排列</option>
              <option value="type">按题型分组</option>
              <option value="source">按来源组合分组</option>
            </select>
            <label>
              <input
                type="checkbox"
                checked={partial}
                onChange={() => {
                  localStorage.partial = !partial ? 'yes' : 'no'
                  useWorkspace.setState({ includePartial: !partial })
                }}
              />
              包含半对
            </label>
            <label>
              <input type="checkbox" checked={incl} onChange={() => hidden(!incl)} />
              显示已掌握和已移出
            </label>
          </div>
        )}
        {section !== '目录' && !!items.length && (
          <button
            className="btn primary mb-3 w-full"
            onClick={() =>
              exercise(
                section === '收藏' ? 'favorites' : 'mistakes',
                grouped ? [...groups.values()].flat() : items,
              )
            }
          >
            练习{section} · {items.length} 题
          </button>
        )}
        {!items.length ? (
          <p className="muted">暂无{section}题目</p>
        ) : grouped && !inExam ? (
          [...groups].map(([type, group]) => (
            <details key={type} open>
              <summary>
                {type} · {group.length}
              </summary>
              {cells(group, true)}
            </details>
          ))
        ) : (
          cells(items, section !== '目录')
        )}
        {exam && <p className="muted mt-4">蓝色为已答，旗标为疑问。交卷前可随时修改。</p>}
        {!exam && section === '目录' && (
          <div className="legend foot">
            <span>
              <i className="accent" />
              当前题
            </span>
            <span>
              <i className="unseen" />
              未做
            </span>
            <span>
              <Star />
              收藏
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
