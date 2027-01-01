import type { ReactNode, ButtonHTMLAttributes } from 'react'
import { create } from 'zustand'
import { X, CircleAlert, CheckCircle2 } from 'lucide-react'
import type { Answer, BankRecord } from '../core/types'

export const typeText = {
  single: '单选题',
  judge: '判断题',
  multi: '多选题',
  short: '简答题',
  fill: '填空题',
  unknown: '自评题',
}
export const resultText = { correct: '答对', wrong: '答错', partial: '半对', unseen: '未做' }
export const rangeText = {
  all: '全部题目',
  mistakes: '错题重练',
  today: '今日复习',
  unseen: '未做题目',
  favorites: '我的收藏',
  custom: '自选题目',
}
export const titleOf = (b: BankRecord) => b.customTitle || b.title
export const textAnswer = (a: Answer | null) =>
  (Array.isArray(a) ? a.map((t) => t || '（空）').join('、') : a) || '未作答'
export function IconButton({
  title,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return <button type="button" className={'icon ' + className} title={title} aria-label={title} {...rest} />
}

type Modal = { id: string; title: string; content: ReactNode; cancel: () => void }
type Overlay = { modals: Modal[]; toast?: { message: string; error: boolean }; busy?: string }
const useOverlay = create<Overlay>(() => ({ modals: [] }))
let timer: ReturnType<typeof setTimeout>
export function notify(message: string, error = false) {
  clearTimeout(timer)
  useOverlay.setState({ toast: { message, error } })
  timer = setTimeout(() => useOverlay.setState({ toast: undefined }), error ? 8000 : 3000)
}
export const isModal = () => !!(useOverlay.getState().modals.length || useOverlay.getState().busy)
export const busy = (busy?: string) => useOverlay.setState({ busy })
export function report(e: unknown) {
  notify(e instanceof Error ? e.message : String(e), true)
}
export function show<T = void>(
  title: string,
  render: (close: (value?: T) => void) => ReactNode,
  canCancel?: () => Promise<boolean>,
) {
  return new Promise<T | undefined>((resolve) => {
    const id = crypto.randomUUID()
    function close(value?: T) {
      useOverlay.setState((s) => ({ modals: s.modals.filter((m) => m.id !== id) }))
      resolve(value)
    }
    const m = {
      id,
      title,
      content: render(close),
      cancel: async () => {
        if (!canCancel || (await canCancel())) close()
      },
    }
    useOverlay.setState((s) => ({ modals: [...s.modals, m] }))
  })
}
export function confirmAction(title: string, body: ReactNode, action = '确定', danger = false) {
  return show<boolean>(title, (close) => (
    <>
      <div className="explain">{body}</div>
      <div className="actions">
        <button className="btn" onClick={() => close()}>
          取消
        </button>
        <button className={danger ? 'btn danger' : 'btn primary'} onClick={() => close(true)}>
          {action}
        </button>
      </div>
    </>
  ))
}
// Close before React detaches the dialog so the browser can restore focus.
function mountDialog(el: HTMLDialogElement | null) {
  if (!el) return
  el.showModal()
  return () => el.close()
}
export function Dialog({
  title,
  cancel,
  className,
  children,
}: Pick<Modal, 'title' | 'cancel'> & { className?: string; children: ReactNode }) {
  return (
    <dialog
      ref={mountDialog}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) cancel()
      }}
    >
      {children}
    </dialog>
  )
}
function openPopover(el: HTMLDivElement | null) {
  if (el?.showPopover && !el.matches(':popover-open')) el.showPopover()
}
export function Overlay() {
  const { modals, toast, busy } = useOverlay()
  return (
    <>
      {modals.map((m) => (
        <Dialog key={m.id} title={m.title} cancel={m.cancel}>
          <section className="modal">
            <header>
              <h2>{m.title}</h2>
              <IconButton title="关闭" onClick={m.cancel}>
                <X />
              </IconButton>
            </header>
            {m.content}
          </section>
        </Dialog>
      ))}
      {busy && (
        <div ref={openPopover} popover="manual" className="cover" role="status">
          <span>{busy}</span>
        </div>
      )}
      {toast && (
        <div
          ref={openPopover}
          popover="manual"
          role="status"
          className={'toast ' + (toast.error ? 'error' : '')}
          onClick={() => useOverlay.setState({ toast: undefined })}
        >
          {toast.error ? <CircleAlert /> : <CheckCircle2 />}
          {toast.message}
        </div>
      )}
    </>
  )
}
