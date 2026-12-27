import { randomUUID } from 'node:crypto'
import { lstat, open, readdir, realpath, rename, unlink, type FileHandle } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { SelectedEntry, Selection } from '../preload'

const MiB = 1024 * 1024
const chunkLimit = 4 * MiB
const selectionLimit = 512 * MiB
const archiveLimit = 256 * MiB
const folderFile = /\.(?:json|png|jpe?g|gif|webp|bmp|avif|svg|ico|tiff?)$/i
type Reader = {
  path: string
  root: string
  size: number
  offset: number
  inode: bigint
  modified: bigint
}
type Writer = {
  handle: string
  file: FileHandle
  target: string
  temporary: string
  remaining: number
}

function within(root: string, path: string) {
  const name = relative(root, path)
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name)
}

async function selectFiles(win: BrowserWindow, mode: Selection, readers: Map<string, Reader>) {
  const folder = mode === 'directory'
  const backup = mode === 'backup'
  const result = await dialog.showOpenDialog(win, {
    title: folder ? '选择题库文件夹' : backup ? '恢复拾题备份' : '导入题库',
    properties: folder ? ['openDirectory'] : backup ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: folder ? [] : [{ name: backup ? '备份' : '题库', extensions: ['json', 'zip'] }],
  })
  const entries: SelectedEntry[] = []
  if (result.canceled) return entries
  let total = 0
  let visited = 0
  async function collect(path: string, root: string, sourceId: string, depth: number) {
    if (++visited > 20000 || depth > 40) throw new Error('所选目录项目过多或嵌套过深')
    const stat = await lstat(path, { bigint: true })
    if (stat.isSymbolicLink() || !within(root, await realpath(path))) return
    if (folder && stat.isDirectory()) {
      for (const name of await readdir(path)) await collect(join(path, name), root, sourceId, depth + 1)
      return
    }
    if (!stat.isFile() || !(folder ? folderFile : /\.(json|zip)$/i).test(path)) return
    const size = Number(stat.size)
    const max = backup ? selectionLimit : /\.zip$/i.test(path) ? archiveLimit : 64 * MiB
    total += size
    if (size > max || total > selectionLimit) throw new Error('文件过大，请分批导入')
    const handle = randomUUID()
    if (size) readers.set(handle, { path, root, size, offset: 0, inode: stat.ino, modified: stat.mtimeNs })
    const relativePath = folder ? relative(root, path).split(sep).join('/') : basename(path)
    entries.push({ sourceId, relativePath, handle, size })
  }
  for (const path of result.filePaths) {
    const root = await realpath(path)
    await collect(root, root, randomUUID(), 0)
  }
  if (!entries.length) throw new Error('未找到可读取的题库文件')
  return entries
}

// File paths and access handles remain private to main/preload. Only the top
// application frame can initiate a dialog. A token authorizes one sequential
// transfer, in bounded chunks, with no renderer-supplied path or read offset.
export function attachDialogs(win: BrowserWindow, entryURL: string) {
  const readers = new Map<string, Reader>()
  let writer: Writer | undefined
  let busy = false
  async function cleanup() {
    readers.clear()
    if (writer) {
      const { file, temporary } = writer
      writer = undefined
      await file.close().catch(() => undefined)
      await unlink(temporary).catch(() => undefined)
    }
  }
  const channels: string[] = []
  function register(name: string, run: (...args: unknown[]) => Promise<unknown>) {
    const channel = 'shiti:' + name
    channels.push(channel)
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (
        win.isDestroyed() ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame?.url !== entryURL
      ) {
        throw new Error('无权访问桌面操作')
      }
      if (busy) throw new Error('请先完成当前操作')
      busy = true
      try {
        return await run(...args)
      } catch (error) {
        await cleanup()
        // System errors may contain absolute paths. Only return the reason.
        if (error instanceof Error && 'code' in error) {
          throw new Error('文件操作失败，请检查权限、文件状态和可用空间（' + error.code + '）')
        }
        throw error
      } finally {
        busy = false
      }
    })
  }
  register('open', async (mode) => {
    if (mode !== 'directory' && mode !== 'files' && mode !== 'backup') throw new Error('无效的导入方式')
    await cleanup()
    return selectFiles(win, mode, readers)
  })
  register('read', async (handle) => {
    const r = typeof handle === 'string' && readers.get(handle)
    if (!r || !within(r.root, await realpath(r.path))) throw new Error('请选择文件后重试')
    const file = await open(r.path, 'r')
    try {
      const stat = await file.stat({ bigint: true })
      if (stat.ino !== r.inode || stat.mtimeNs !== r.modified || Number(stat.size) !== r.size) {
        throw new Error('选择的文件已变更，请重新导入')
      }
      const bytes = new Uint8Array(Math.min(chunkLimit, r.size - r.offset))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, r.offset)
      if (!bytesRead) throw new Error('读取不完整，请重新导入')
      r.offset += bytesRead
      if (r.offset === r.size) readers.delete(String(handle))
      return bytes.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  })
  register('save', async (name, size) => {
    if (
      typeof name !== 'string' ||
      !/^[\p{L}\d_.() -]{1,160}\.(json|zip)$/iu.test(name) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > selectionLimit
    ) {
      throw new Error('备份文件名或大小无效')
    }
    await cleanup()
    const ext = extname(name).toLowerCase()
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '保存拾题备份',
      defaultPath: name,
      filters: [{ name: '拾题备份', extensions: [ext.slice(1)] }],
    })
    if (canceled || !filePath) return null
    if (extname(filePath).toLowerCase() !== ext) throw new Error('请选择 ' + ext + ' 文件')
    const handle = randomUUID()
    const temporary = filePath + '.' + handle + '.tmp'
    const file = await open(temporary, 'wx', 0o600)
    writer = { handle, file, target: filePath, temporary, remaining: size }
    return handle
  })
  register('write', async (handle, bytes) => {
    if (
      !writer ||
      writer.handle !== handle ||
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > Math.min(chunkLimit, writer.remaining)
    ) {
      throw new Error('备份文件写入中断，请重试')
    }
    const stream = writer
    await stream.file.writeFile(bytes)
    stream.remaining -= bytes.length
    if (stream.remaining === 0) {
      await stream.file.sync()
      await stream.file.close()
      await rename(stream.temporary, stream.target)
      writer = undefined
    }
  })
  register('external', async (raw) => {
    if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw)) throw new Error('链接无效')
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('仅支持 HTTPS 链接')
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: '在系统浏览器中打开 ' + url.host + '？',
      detail: url.href,
      buttons: ['取消', '打开'],
      cancelId: 0,
      defaultId: 0,
    })
    if (response === 1) await shell.openExternal(url.href)
  })
  win.on('closed', () => {
    for (const channel of channels) ipcMain.removeHandler(channel)
    void cleanup()
  })
}
