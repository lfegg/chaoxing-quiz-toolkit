import { contextBridge, ipcRenderer } from 'electron'

export type Selection = 'files' | 'directory' | 'backup'
export type SelectedFile = { sourceId: string; relativePath: string; bytes: Uint8Array }
export type SelectedEntry = Omit<SelectedFile, 'bytes'> & { handle: string; size: number }

interface DesktopBridge {
  openFiles(mode: Selection): Promise<SelectedFile[]>
  saveBackup(bytes: Uint8Array, name: string): Promise<'saved' | 'cancelled'>
  openExternal(url: string): Promise<void>
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge
  }
}

const bridge: DesktopBridge = {
  async openFiles(mode) {
    const entries: SelectedEntry[] = await ipcRenderer.invoke('shiti:open', mode)
    const files: SelectedFile[] = []
    for (const { sourceId, relativePath, handle, size } of entries) {
      const bytes = new Uint8Array(size)
      let offset = 0
      while (offset < size) {
        const chunk: Uint8Array = await ipcRenderer.invoke('shiti:read', handle)
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      files.push({ sourceId, relativePath, bytes })
    }
    return files
  },
  async saveBackup(bytes, name) {
    const handle: string | null = await ipcRenderer.invoke('shiti:save', name, bytes.byteLength)
    if (!handle) return 'cancelled'
    const chunk = 4 * 1024 * 1024
    for (let i = 0; i < bytes.byteLength; i += chunk) {
      await ipcRenderer.invoke('shiti:write', handle, bytes.slice(i, i + chunk))
    }
    return 'saved'
  },
  openExternal: (url) => ipcRenderer.invoke('shiti:external', url),
}
contextBridge.exposeInMainWorld('desktopBridge', bridge)
