import { app, BrowserWindow, Menu, session } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { attachDialogs } from './ipc'

const here = dirname(fileURLToPath(import.meta.url))
const renderer = pathToFileURL(join(here, '../renderer/index.html')).href

function applicationURL() {
  if (app.isPackaged || !process.env.ELECTRON_RENDERER_URL) return renderer
  const dev = new URL(process.env.ELECTRON_RENDERER_URL)
  if (
    !['http:', 'https:'].includes(dev.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(dev.hostname)
  ) {
    throw new Error('开发服务器仅允许本机地址')
  }
  return dev.href
}

function createWindow() {
  const url = applicationURL()
  const win = new BrowserWindow({
    title: '拾题',
    width: 1440,
    height: 920,
    minWidth: 680,
    minHeight: 500,
    show: false,
    backgroundColor: '#f7f8fa',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(here, '../preload/index.cjs'),
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  attachDialogs(win, url)
  win.once('ready-to-show', () => win.show())
  void win.loadURL(url)
}

app.setName('拾题')
app.setAppUserModelId('cn.shiti.practice')
app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  const local = session.defaultSession
  local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  local.setPermissionCheckHandler(() => false)
  if (app.isPackaged) {
    const root = new URL('.', renderer).href
    local.webRequest.onBeforeRequest((details, callback) => {
      const { url } = details
      callback({ cancel: !url.startsWith(root) && !/^(blob:|data:)/.test(url) })
    })
  }
  createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
