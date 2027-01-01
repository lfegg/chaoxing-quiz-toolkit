import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { Download, RefreshCw, Smartphone, X } from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import { platform } from '../platform/platform'
import {
  applyServiceWorkerUpdate,
  isStandalone,
  registerServiceWorker,
  requestPersistentStorage,
  storageInfo,
  type StorageInfo,
} from '../platform/pwa'
import { IconButton, notify, report, show } from './ui'
import './pwa.css'

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
type PwaState = { canInstall: boolean; standalone: boolean; dismissed: boolean; updateReady: boolean }
const DISMISS_KEY = 'shiti.pwa.install-dismissed.v1'
const usePwa = create<PwaState>(() => ({
  canInstall: false,
  standalone: false,
  dismissed: false,
  updateReady: false,
}))
let installPrompt: InstallPrompt | null = null
let started = false

function onIOS() {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

export function initPwa() {
  if (started || isTauri()) return
  started = true
  let dismissed = false
  try {
    dismissed = localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    /* storage can be blocked in private windows */
  }
  usePwa.setState({ standalone: isStandalone(), dismissed })
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    installPrompt = event as InstallPrompt
    usePwa.setState({ canInstall: true })
  })
  window.addEventListener('appinstalled', () => {
    installPrompt = null
    usePwa.setState({ canInstall: false, standalone: true })
    void requestPersistentStorage()
    notify('拾题已安装到本机')
  })
  window
    .matchMedia('(display-mode: standalone)')
    .addEventListener?.('change', () => usePwa.setState({ standalone: isStandalone() }))
  if (import.meta.env.PROD) {
    void registerServiceWorker(() => usePwa.setState({ updateReady: true })).catch(() => {})
  }
  void requestPersistentStorage()
}

function dismissInstall() {
  try {
    localStorage.setItem(DISMISS_KEY, '1')
  } catch {
    /* ignore blocked storage */
  }
  usePwa.setState({ dismissed: true })
}

export function showInstallGuide() {
  return show<void>('安装到主屏幕', (close) => (
    <div className="stack pwa-guide">
      {onIOS() ? (
        <>
          <p className="explain">
            用 iPhone / iPad 的 Safari 把拾题添加到主屏幕，之后可像 App 一样离线打开。
          </p>
          <ol>
            <li>
              <b>点分享按钮</b>：Safari 底部（或顶部）带向上箭头的方框。
            </li>
            <li>
              <b>添加到主屏幕</b>：在分享面板中向上滑，选择该操作。
            </li>
            <li>
              <b>点添加</b>：确认后，从主屏幕的拾题图标打开。
            </li>
          </ol>
          <p className="muted">如果是在微信等应用里打开的，请先选择「在浏览器中打开」，再用 Safari 操作。</p>
        </>
      ) : (
        <>
          <p className="explain">用浏览器菜单把拾题安装到主屏幕或桌面，之后可像 App 一样离线打开。</p>
          <ol>
            <li>Android Chrome / Edge：点菜单，选择「安装应用」或「添加到主屏幕」。</li>
            <li>电脑 Chrome / Edge：点地址栏右侧的安装图标，或在浏览器菜单选择「安装拾题」。</li>
            <li>macOS Safari：在「文件」菜单选择「添加到程序坞」。</li>
          </ol>
        </>
      )}
      <p className="muted">安装不会经过应用商店；题库与进度仍保存在本机，请定期备份。</p>
      <button className="btn primary" onClick={() => close()}>
        知道了
      </button>
    </div>
  ))
}

export async function installOrGuide() {
  if (!installPrompt) return showInstallGuide()
  const event = installPrompt
  installPrompt = null
  usePwa.setState({ canInstall: false })
  try {
    await event.prompt()
    await event.userChoice
  } catch {
    await showInstallGuide()
  }
}

export function PwaBanners() {
  const { updateReady, canInstall, standalone, dismissed } = usePwa()
  if (isTauri()) return null
  const showInstall = !standalone && !dismissed && (canInstall || onIOS())
  if (!updateReady && !showInstall) return null
  return (
    <div className="pwa-banners">
      {updateReady && (
        <div className="pwa-banner" role="status">
          <RefreshCw />
          <span>新版本已准备好，刷新即可使用。</span>
          <button type="button" className="btn primary" onClick={() => void applyServiceWorkerUpdate()}>
            刷新更新
          </button>
          <IconButton title="稍后更新" onClick={() => usePwa.setState({ updateReady: false })}>
            <X />
          </IconButton>
        </div>
      )}
      {!updateReady && showInstall && (
        <div className="pwa-banner install" role="region" aria-label="安装拾题">
          <Smartphone />
          <span>{onIOS() ? '添加到主屏幕，离线也能刷题。' : '安装拾题到桌面，离线也能刷题。'}</span>
          <button type="button" className="btn primary" onClick={() => void installOrGuide().catch(report)}>
            {canInstall ? '安装' : '查看方法'}
          </button>
          <IconButton title="暂不安装" onClick={dismissInstall}>
            <X />
          </IconButton>
        </div>
      )}
    </div>
  )
}

function bytes(value: number) {
  if (value < 1024 * 1024) return Math.max(1, Math.round(value / 1024)) + ' KB'
  return (value / 1024 / 1024).toFixed(1) + ' MB'
}

function storageText(info: StorageInfo) {
  const used = info.usage == null ? '' : `本机已用 ${bytes(info.usage)}。`
  if (info.persistent === true) return `存储：已开启持久保留。${used}仍建议定期导出备份。`
  if (info.persistent === false) return `存储：浏览器可能在空间不足时清理数据。${used}请定期导出备份。`
  return `存储：数据仅保存在本机。${used}请定期导出备份。`
}

export function PwaBackupInfo() {
  const web = platform.kind === 'web'
  const standalone = usePwa((s) => s.standalone)
  const [info, setInfo] = useState<StorageInfo>()
  useEffect(() => {
    if (!web) return
    let active = true
    void storageInfo().then((value) => {
      if (active) setInfo(value)
    })
    return () => {
      active = false
    }
  }, [web])
  if (!web) return null
  return (
    <div className="pwa-backup-info">
      {info && <small>{storageText(info)}</small>}
      {!standalone && (
        <button type="button" className="btn" onClick={() => void installOrGuide().catch(report)}>
          <Download />
          安装到手机 / 桌面
        </button>
      )}
    </div>
  )
}
