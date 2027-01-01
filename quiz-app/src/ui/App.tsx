import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  BookOpen,
  CircleCheck,
  CloudUpload,
  ClipboardPenLine,
  Focus,
  History,
  Moon,
  PanelLeft,
  PanelRight,
  Sun,
  Minimize,
  X,
  BookPlus,
} from 'lucide-react'
import { localDay, stats } from '../core/learning'
import { db } from '../db/database'
import brand from './brand.svg'
import { Navigator, Library } from './Sidebars'
import { Practice } from './Practice'
import { history, newRound, retrySave, useWorkspace, type Context } from './workspace'
import { Dialog, IconButton, Overlay, isModal, report } from './ui'
import { importDialog, importFiles } from './transfer'
import { platform } from '../platform/platform'
import { PwaBanners } from './Pwa'

type Side = 'left' | 'right'
const defaults = { left: 260, right: 280, hideLeft: false, hideRight: false, dark: false }
const key = 'quiz.layout.v1'
const breakpoint = { left: 920, right: 1180 }
const minWidth = { left: 220, right: 240 }
function railWidth(side: Side, width: number) {
  const min = minWidth[side]
  return Number.isFinite(width) ? Math.min(min + 160, Math.max(min, Math.round(width))) : defaults[side]
}
function readLayout(): typeof defaults {
  try {
    const layout = { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') }
    return { ...layout, left: railWidth('left', layout.left), right: railWidth('right', layout.right) }
  } catch {
    return defaults
  }
}
function Rail({
  side,
  width,
  setWidth,
  children,
}: {
  side: Side
  width: number
  setWidth: (w: number) => void
  children: ReactNode
}) {
  const sign = side === 'left' ? 1 : -1
  const min = minWidth[side]
  // Keep pointer moves local. Persist the final width once the handle is released.
  const [drag, setDrag] = useState<{ pointerId: number; startX: number; width: number }>()
  const current = drag?.width ?? width
  function finishDrag(e: ReactPointerEvent<HTMLDivElement>) {
    if (drag?.pointerId !== e.pointerId) return
    setDrag(undefined)
    if (current !== width) setWidth(current)
  }
  return (
    <aside style={{ width: current }} className={'rail ' + side}>
      {children}
      <div
        role="separator"
        tabIndex={0}
        aria-label={side === 'left' ? '调整题库栏宽度' : '调整进度栏宽度'}
        aria-orientation="vertical"
        aria-valuenow={current}
        aria-valuemax={min + 160}
        aria-valuemin={min}
        className={'resizer' + (drag ? ' dragging' : '')}
        onDoubleClick={() => setWidth(defaults[side])}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.stopPropagation()
            e.preventDefault()
            setWidth(railWidth(side, width + (e.key === 'ArrowLeft' ? -10 : 10) * sign))
          }
        }}
        onPointerDown={(e) => {
          if (drag || e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag({ pointerId: e.pointerId, startX: e.clientX, width })
        }}
        onPointerMove={(e) => {
          if (drag?.pointerId !== e.pointerId || !(e.buttons & 1)) return
          const next = railWidth(side, width + (e.clientX - drag.startX) * sign)
          if (next !== current) setDrag({ ...drag, width: next })
        }}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
      />
    </aside>
  )
}
function Drawer({ side, close, children }: { side: Side; close: () => void; children: ReactNode }) {
  return (
    <Dialog className={'drawer ' + side} title={side === 'left' ? '题库栏' : '进度栏'} cancel={close}>
      <aside>
        <IconButton className="drawer-close" title="关闭侧栏" onClick={close}>
          <X />
        </IconButton>
        {children}
      </aside>
    </Dialog>
  )
}

function useLibrary() {
  const [day, date] = useState(localDay())
  useEffect(() => {
    const sync = () => date(localDay())
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    const timer = setInterval(sync, 15000)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  const banks = useLiveQuery(() => db.banks.toArray(), [])
  const questions = useLiveQuery(() => db.questions.orderBy('[bankId+index]').toArray(), [])
  const progress = useLiveQuery(() => db.progress.toArray(), [])
  const partial = useWorkspace((st) => st.includePartial)
  return useMemo(() => {
    const totals = new Map<string, ReturnType<typeof stats>>()
    const grouped = new Map<string, NonNullable<typeof questions>>()
    const records = new Map<string, NonNullable<typeof progress>>()
    for (const q of questions || []) {
      if (!grouped.has(q.bankId)) grouped.set(q.bankId, [])
      grouped.get(q.bankId)!.push(q)
    }
    for (const p of progress || []) {
      if (!records.has(p.bankId)) records.set(p.bankId, [])
      records.get(p.bankId)!.push(p)
    }
    for (const b of banks || [])
      totals.set(b.id, stats(grouped.get(b.id) || [], records.get(b.id) || [], day, partial))
    return { totals, grouped, banks: banks || [], ps: new Map(progress?.map((p) => [p.questionKey, p])) }
  }, [questions, progress, banks, day, partial])
}

export function App() {
  const { session: s, save, ready } = useWorkspace()
  const { totals, grouped, banks, ps } = useLibrary()
  const bank = banks.find((b) => b.id === s?.bankId)
  const qs = bank && grouped.get(bank.id)
  const ctx: Context | undefined =
    bank &&
    s &&
    qs?.length === bank.questionCount &&
    qs.every((q) => ps.has(q.key)) &&
    ps.has(s.items[s.cursor].questionKey)
      ? { bank, s, qs, ps, counts: totals.get(bank.id)!, exam: s.mode === 'exam' && s.status === 'active' }
      : undefined
  const [layout, change] = useState(readLayout)
  const [focus, setFocus] = useState(false)
  const [width, resize] = useState(window.innerWidth)
  const [drawer, open] = useState<Side>()
  const [drag, showDrop] = useState(false)
  const narrow = (side: Side) => width < breakpoint[side]
  const toggle = (side: Side) => {
    if (narrow(side)) open(drawer === side ? undefined : side)
    else {
      setFocus(false)
      const k = side === 'left' ? 'hideLeft' : 'hideRight'
      change((l) => ({ ...l, [k]: focus ? false : !l[k] }))
    }
  }
  const close = () => open(undefined)
  useEffect(() => {
    const preventClose = (e: BeforeUnloadEvent) => {
      if (useWorkspace.getState().save !== '已保存') {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', preventClose)
    return () => window.removeEventListener('beforeunload', preventClose)
  }, [])
  useEffect(() => {
    const onSize = () => {
      const next = window.innerWidth
      resize(next)
      open((side) => (side && next < breakpoint[side] ? side : undefined))
    }
    window.addEventListener('resize', onSize)
    return () => window.removeEventListener('resize', onSize)
  }, [])
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(layout))
    document.documentElement.classList.toggle('dark', layout.dark)
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', layout.dark ? '#161715' : '#f3f2ec')
  }, [layout])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (isModal() || e.isComposing || e.repeat || e.shiftKey || !(e.ctrlKey || e.metaKey)) return
      if ((e.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return
      if (e.key.toLowerCase() === 'b' || e.code === 'KeyB') {
        e.preventDefault()
        toggle(e.altKey ? 'right' : 'left')
      }
      if (e.key === '.' && !e.altKey) {
        e.preventDefault()
        setFocus((v) => !v)
        close()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  useEffect(() => {
    const dragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault()
        showDrop(!isModal())
      }
    }
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) showDrop(false)
    }
    const drop = (e: DragEvent) => {
      showDrop(false)
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault()
        if (!isModal()) {
          close()
          void importFiles(platform.readDataTransfer(e.dataTransfer)).catch(report)
        }
      }
    }
    window.addEventListener('dragover', dragOver)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', dragOver)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])
  function side(which: Side) {
    const left = which === 'left'
    const content = left ? (
      <Library {...{ banks, totals, ctx, close }} />
    ) : ctx ? (
      <Navigator key={ctx.s.id} ctx={ctx} close={close} />
    ) : (
      <p className="muted p-6">先选择或导入题库</p>
    )
    if (narrow(which))
      return drawer === which ? (
        <Drawer side={which} close={close}>
          {content}
        </Drawer>
      ) : null
    if (focus || (left ? layout.hideLeft : layout.hideRight)) return null
    return (
      <Rail side={which} width={layout[which]} setWidth={(n) => change((l) => ({ ...l, [which]: n }))}>
        {content}
      </Rail>
    )
  }
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <img src={brand} alt="" />
          <span className="brand-text">
            <strong>拾题</strong>
            <small className="brand-code">SHITI / LOCAL</small>
          </span>
        </div>
        <IconButton title="切换题库栏" onClick={() => toggle('left')}>
          <PanelLeft />
        </IconButton>
        {ctx && (
          <div className="modes">
            <button
              aria-label="练习模式"
              aria-pressed={s?.mode === 'practice'}
              onClick={() => newRound(ctx).catch(report)}
            >
              <BookOpen />
              <span className="mode-label">
                练习<span>模式</span>
              </span>
            </button>
            <button
              aria-label="自测模式"
              aria-pressed={s?.mode === 'exam'}
              onClick={() => newRound(ctx, 'exam').catch(report)}
            >
              <ClipboardPenLine />
              <span className="mode-label">
                自测<span>模式</span>
              </span>
            </button>
          </div>
        )}
        <div className="spacer" />
        {typeof save === 'string' && (
          <span className="saved" role="status">
            {save === '已保存' && <CircleCheck />}
            {save}
          </span>
        )}
        <IconButton
          title={focus ? '退出专注' : '专注模式'}
          className="focus-toggle"
          onClick={() => setFocus((v) => !v)}
        >
          {focus ? <Minimize /> : <Focus />}
        </IconButton>
        <IconButton
          title={layout.dark ? '浅色模式' : '深色模式'}
          onClick={() => change({ ...layout, dark: !layout.dark })}
        >
          {layout.dark ? <Sun /> : <Moon />}
        </IconButton>
        {ctx && (
          <IconButton className="mobile-history" title="练习记录" onClick={() => history(ctx).catch(report)}>
            <History />
          </IconButton>
        )}
        <div className="rule" />
        <IconButton title="切换进度栏" onClick={() => toggle('right')}>
          <PanelRight />
        </IconButton>
      </header>
      <PwaBanners />
      {typeof save !== 'string' && (
        <div className="save-error" role="alert">
          <span title={save.error}>{save.error.split('\n', 1)[0]}</span>
          <button onClick={retrySave}>保存失败，重试</button>
        </div>
      )}
      <div className="workspace">
        {side('left')}
        {ctx ? (
          <Practice key={ctx.s.items[ctx.s.cursor].attemptId} ctx={ctx} drawer={!!drawer} />
        ) : (
          <main className="empty">
            {ready && !s ? (
              <>
                <BookPlus />
                <h1>选择或导入一份题库</h1>
                <p>
                  {platform.isMobile
                    ? '支持 JSON、ZIP 和 Word、PDF 文档'
                    : '支持 JSON、ZIP、文件夹和 Word、PDF 文档'}
                </p>
                <button className="btn primary" onClick={() => importDialog().catch(report)}>
                  导入题库
                </button>
              </>
            ) : (
              <p>正在打开学习记录…</p>
            )}
          </main>
        )}
        {side('right')}
      </div>
      {drag && (
        <div className="cover drop">
          <span>
            <CloudUpload />
            松开以导入题库或转换文档
          </span>
        </div>
      )}
      <Overlay />
    </div>
  )
}
