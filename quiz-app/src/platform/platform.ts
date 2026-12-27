import { isTauri } from '@tauri-apps/api/core'
import { saveBackup, selectFiles, type Selection } from './desktop'
import type { VirtualFile } from '../core/types'

export interface PlatformAdapter {
  kind: 'tauri' | 'web'
  openFilesDialog(mode?: Selection): Promise<VirtualFile[]>
  openDirectoryDialog(): Promise<VirtualFile[]>
  readDataTransfer(dt: DataTransfer): Promise<VirtualFile[]>
  saveBlobToUser(blob: Blob, name: string): Promise<'requested' | 'saved' | 'cancelled'>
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
async function choose(mode: Selection = 'files'): Promise<VirtualFile[]> {
  if (desktop) return selectFiles(mode)
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (mode === 'directory') input.webkitdirectory = true
    else input.accept = '.json,.zip'
    input.multiple = mode !== 'backup'
    input.onchange = () => resolve(fromFiles([...(input.files || [])], mode === 'directory'))
    input.oncancel = () => resolve([])
    input.click()
  })
}

export const platform: PlatformAdapter = {
  kind: desktop ? 'tauri' : 'web',
  openFilesDialog: choose,
  openDirectoryDialog: () => choose('directory'),
  readDataTransfer: dropped,
  async saveBlobToUser(blob, name) {
    if (desktop) return saveBackup(blob, name)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
    return 'requested'
  },
}
