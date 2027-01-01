import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initDB } from '../db/database'
import { seedExamples } from './samples'
import { openBank } from './workspace'
import { initPwa } from './Pwa'
import 'katex/dist/katex.min.css'
import './index.css'

initPwa()
const root = createRoot(document.getElementById('root')!)
async function init() {
  await initDB()
  if (navigator.locks) await navigator.locks.request('shiti-first-run', seedExamples)
  else await seedExamples()
  await openBank(undefined, true)
  root.render(<App />)
}
init().catch((e) => {
  root.render(
    <div className="empty">
      <h1>无法打开拾题</h1>
      <p>{String(e)}</p>
      <p>请确认已允许本地存储，并通过本机服务器或 HTTPS 打开应用。</p>
      <button className="btn" onClick={() => location.reload()}>
        重新加载
      </button>
    </div>,
  )
})
