import { invoke } from '@tauri-apps/api/core'
import type { VirtualFile } from '../core/types'

export type Selection = 'files' | 'directory' | 'backup'
type SelectedEntry = { sourceId: string; relativePath: string; handle: string; size: number }
const chunkSize = 4 * 1024 * 1024

// Only one native transfer owns the Rust session at a time. Readers and
// temporary writers must also be released if the WebView aborts mid-transfer.
let active = false
async function transfer<T>(operation: () => Promise<T>): Promise<T> {
  if (active) throw Error('请先完成当前操作')
  active = true
  try {
    return await operation()
  } catch (error) {
    await invoke('cancel_transfer').catch(() => {})
    throw error instanceof Error ? error : Error(String(error))
  } finally {
    active = false
  }
}

export function selectFiles(mode: Selection): Promise<VirtualFile[]> {
  return transfer(async () => {
    const entries = await invoke<SelectedEntry[]>('select_files', { mode })
    const files: VirtualFile[] = []
    for (const { sourceId, relativePath, handle, size } of entries) {
      const parts: ArrayBuffer[] = []
      let remaining = size
      while (remaining > 0) {
        const chunk = await invoke<ArrayBuffer>('read_chunk', { handle })
        if (
          !(chunk instanceof ArrayBuffer) ||
          !chunk.byteLength ||
          chunk.byteLength > Math.min(remaining, chunkSize)
        )
          throw Error('读取不完整，请重新导入')
        parts.push(chunk)
        remaining -= chunk.byteLength
      }
      const blob = new Blob(parts)
      files.push({ sourceId, relativePath, readBlob: async () => blob })
    }
    return files
  })
}

export function saveBackup(blob: Blob, name: string): Promise<'saved' | 'cancelled'> {
  return transfer(async () => {
    const handle = await invoke<string | null>('begin_save', { name, size: blob.size })
    if (!handle) return 'cancelled'
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const bytes = await blob.slice(offset, offset + chunkSize).arrayBuffer()
      await invoke('write_chunk', bytes, { headers: { 'x-shiti-handle': handle } })
    }
    return 'saved'
  })
}

export function openExternal(url: string) {
  return invoke<void>('open_external', { url })
}
