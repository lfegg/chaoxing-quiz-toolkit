import { isTauri } from '@tauri-apps/api/core'
import { saveBackup, selectFiles, type Selection } from './desktop'
import type { VirtualFile } from '../core/types'

export type SaveResult = 'requested' | 'saved' | 'cancelled' | 'shared'
export interface PlatformAdapter {
  kind: 'tauri' | 'web'
  isMobile: boolean
  openFilesDialog(mode?: Selection): Promise<VirtualFile[]>
  openDirectoryDialog(): Promise<VirtualFile[]>
  readDataTransfer(dt: DataTransfer): Promise<VirtualFile[]>
  saveBlobToUser(blob: Blob, name: string): Promise<SaveResult>
}

function fromFiles(files: File[], directory = false): VirtualFile[] {
  const id = crypto.randomUUID()
  return files.map((file) => ({
    sourceId: directory ? id : crypto.randomUUID(),
    relativePath: file.webkitRelativePath || file.name,
    readBlob: async () => file,
  }))
}

async function dropped(dt: DataTransfer) {
  const entries = Array.from(dt.items, (item) => item.webkitGetAsEntry?.()).filter((e) => !!e)
  if (!entries.length) return fromFiles([...dt.files])
  const files: VirtualFile[] = []
  async function visit(e: FileSystemEntry, sourceId: string, prefix: string): Promise<void> {
    if (files.length >= 10000 || prefix.length > 2048) throw Error('目录条目过多或层级过深')
    if (e.isFile) {
      files.push({
        sourceId,
        relativePath: prefix + e.name,
        readBlob: () =>
          new Promise<File>((resolve, reject) => (e as FileSystemFileEntry).file(resolve, reject)),
      })
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader()
      while (true) {
        const part = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        )
        if (!part.length) break
        for (const child of part) await visit(child, sourceId, prefix + e.name + '/')
      }
    }
  }
  for (const entry of entries) await visit(entry, crypto.randomUUID(), '')
  return files
}

const desktop = isTauri()
const mobileUA =
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const touchOnly =
  window.matchMedia?.('(pointer: coarse)').matches && window.matchMedia?.('(hover: none)').matches
const mobile = !desktop && (mobileUA || touchOnly)

async function shareFile(blob: Blob, name: string): Promise<SaveResult | undefined> {
  if (!mobile) return
  const share = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean
    share?: (data: ShareData) => Promise<void>
  }
  if (typeof share.share !== 'function') return
  const type = blob.type || (/\.zip$/i.test(name) ? 'application/zip' : 'application/json')
  const file = new File([blob], name, { type })
  if (typeof share.canShare === 'function' && !share.canShare({ files: [file] })) return
  try {
    await share.share({ files: [file], title: name })
    return 'shared'
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    // Browsers without file sharing fall back to a regular download.
  }
}

async function choose(mode: Selection = 'files'): Promise<VirtualFile[]> {
  if (desktop) return selectFiles(mode)
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (mode === 'directory') input.webkitdirectory = true
    else input.accept = '.json,.zip,application/json,application/zip'
    input.multiple = mode !== 'backup'
    input.onchange = () => resolve(fromFiles([...(input.files || [])], mode === 'directory'))
    input.oncancel = () => resolve([])
    input.click()
  })
}

export const platform: PlatformAdapter = {
  kind: desktop ? 'tauri' : 'web',
  isMobile: mobile,
  openFilesDialog: choose,
  openDirectoryDialog: () => choose('directory'),
  readDataTransfer: dropped,
  async saveBlobToUser(blob, name) {
    if (desktop) return saveBackup(blob, name)
    const shared = await shareFile(blob, name)
    if (shared) return shared
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
    return 'requested'
  },
}
