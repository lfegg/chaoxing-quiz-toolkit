import { beforeEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { saveBackup, selectFiles } from '../../src/platform/desktop'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const ipc = vi.mocked(invoke)
const entry = { sourceId: 'bank', relativePath: '卷一/题库.json', size: 3, handle: 'read' }

beforeEach(() => {
  ipc.mockReset()
})

test('directory selections keep their relative paths and can be read repeatedly after IPC ends', async () => {
  ipc
    .mockResolvedValueOnce([entry, { ...entry, relativePath: '空.json', size: 0 }])
    .mockResolvedValueOnce(Uint8Array.of(1, 2).buffer)
    .mockResolvedValueOnce(Uint8Array.of(3).buffer)
  const files = await selectFiles('directory')
  expect(files[0]).toMatchObject({ sourceId: 'bank', relativePath: entry.relativePath })
  expect(await (await files[0].readBlob()).arrayBuffer()).toEqual(Uint8Array.of(1, 2, 3).buffer)
  expect((await files[0].readBlob()).size).toBe(3)
  expect((await files[1].readBlob()).size).toBe(0)
  expect(ipc.mock.calls).toEqual([
    ['select_files', { mode: 'directory' }],
    ['read_chunk', { handle: 'read' }],
    ['read_chunk', { handle: 'read' }],
  ])
})

test('cancelled dialogs do not read or save files', async () => {
  ipc.mockResolvedValueOnce([]).mockResolvedValueOnce(null)
  expect(await selectFiles('backup')).toEqual([])
  expect(await saveBackup(new Blob(['{}']), '测试.json')).toBe('cancelled')
  expect(ipc).toHaveBeenCalledTimes(2)
})

test('invalid chunks terminate the transfer and release handles', async () => {
  for (const invalid of [new ArrayBuffer(0), new ArrayBuffer(4), 'invalid']) {
    ipc.mockResolvedValueOnce([entry]).mockResolvedValueOnce(invalid).mockResolvedValueOnce(undefined)
    await expect(selectFiles('files')).rejects.toThrow('读取不完整')
    expect(ipc).toHaveBeenLastCalledWith('cancel_transfer')
  }
})

test('backups use bounded binary writes with one opaque handle', async () => {
  const limit = 4 * 1024 * 1024
  const blob = new Blob([new ArrayBuffer(limit), Uint8Array.of(4, 5)])
  ipc.mockResolvedValueOnce('session')
  expect(await saveBackup(blob, '完整备份.zip')).toBe('saved')
  expect(ipc).toHaveBeenNthCalledWith(1, 'begin_save', { name: '完整备份.zip', size: blob.size })
  const parts = ipc.mock.calls.slice(1)
  expect(parts.map(([_, bytes]) => (bytes as ArrayBuffer).byteLength)).toEqual([limit, 2])
  expect(parts[1]).toEqual([
    'write_chunk',
    Uint8Array.of(4, 5).buffer,
    { headers: { 'x-shiti-handle': 'session' } },
  ])
})

test('overlapping actions cannot replace an active writer, and an interrupted save can be retried', async () => {
  const blob = new Blob(['{}'])
  ipc.mockResolvedValueOnce('session').mockRejectedValueOnce('写入失败').mockResolvedValueOnce(undefined)
  const writing = saveBackup(blob, '进度.json')
  await expect(selectFiles('files')).rejects.toThrow('请先完成当前操作')
  await expect(writing).rejects.toThrow('写入失败')
  expect(ipc).toHaveBeenLastCalledWith('cancel_transfer')
  ipc.mockResolvedValueOnce('retry')
  expect(await saveBackup(blob, '进度.json')).toBe('saved')
})
