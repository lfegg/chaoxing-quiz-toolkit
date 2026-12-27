import JSZip from 'jszip'

const MiB = 1024 * 1024
export const importLimits = { maxCount: 10_000, maxFile: 64 * MiB, maxTotal: 256 * MiB }

/** Only logical paths within one upload are accepted. Never resolve against the current page. */
export function safePath(path: string): string {
  const clean = path.replaceAll('\\', '/').normalize('NFC')
  if (
    /[:\x00-\x1f\x7f]/u.test(clean) ||
    clean.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('文件路径不合法，必须为目录内的相对路径')
  }
  return clean
}

export function resolveImagePath(src: string): string {
  const path = decodeURIComponent(src.trim().split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, '')
  return safePath(path)
}

export async function hashBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

interface ZipMeta {
  size: number
  crc: number
}

// Check the original directory before JSZip normalizes paths or overwrites duplicate entries.
// Only conventional single-volume UTF-8 exports and backups are supported.
function readDirectory(data: ArrayBuffer, limits: typeof importLimits) {
  const view = new DataView(data)
  const u16 = (pos: number) => view.getUint16(pos, true)
  const u32 = (pos: number) => view.getUint32(pos, true)
  let end = data.byteLength - 22
  const min = Math.max(0, end - 65535)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.byteLength)) end--
  if (end < min || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) {
    throw new Error('ZIP 已损坏或使用了分卷格式')
  }
  const count = u16(end + 10)
  if (count > limits.maxCount) throw new Error(`ZIP 超过 ${limits.maxCount} 项限制`)
  let pos = u32(end + 16)
  if (pos + u32(end + 12) !== end) throw new Error('ZIP 目录损坏或格式不支持')
  const result = new Map<string, ZipMeta>()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0
  for (let n = 0; n < count; n++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw new Error('ZIP 条目损坏')
    const size = u32(pos + 24)
    const nameSize = u16(pos + 28)
    if (pos + 46 + nameSize > end) throw new Error('ZIP 文件名损坏')
    const name = decoder.decode(new Uint8Array(data, pos + 46, nameSize))
    const path = safePath(name.replace(/[/\\]$/, ''))
    if (result.has(path)) throw new Error(`ZIP 路径重复：${path}`)
    total += size
    if (size > limits.maxFile || total > limits.maxTotal) {
      throw new Error(
        `解压大小超出限制（单文件 ${limits.maxFile / MiB} MiB，合计 ${limits.maxTotal / MiB} MiB）`,
      )
    }
    result.set(path, { size, crc: u32(pos + 16) })
    pos += 46 + nameSize + u16(pos + 30) + u16(pos + 32)
  }
  if (pos !== end) throw new Error('ZIP 条目数与目录不符')
  return result
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0)
  return i
})

// Avoid loading all entries into memory in parallel or trusting the claimed expansion size.
function readEntry(entry: JSZip.JSZipObject, { size, crc }: ZipMeta): Promise<Blob> {
  return new Promise((resolve, reject) => {
    // JSZip 3.10 exposes this method at runtime but omits it from JSZipObject's declarations.
    type StreamingEntry = JSZip.JSZipObject & {
      internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>
    }
    const stream = (entry as StreamingEntry).internalStream('uint8array')
    const bytes = new Uint8Array(size)
    let cursor = 0
    let checksum = -1
    stream
      .on('data', (chunk) => {
        if (cursor + chunk.length > size) {
          stream.pause()
          reject(new Error('ZIP 文件实际大小超过声明值'))
          return
        }
        bytes.set(chunk, cursor)
        cursor += chunk.length
        for (let i = 0; i < chunk.length; i++)
          checksum = (checksum >>> 8) ^ crcTable[(checksum ^ chunk[i]) & 255]
      })
      .on('error', reject)
      .on('end', () => {
        if (cursor !== size || ~checksum >>> 0 !== crc) reject(new Error('ZIP 文件校验失败'))
        else resolve(new Blob([bytes]))
      })
      .resume()
  })
}

export async function unpackZip(
  blob: Blob,
  options: Partial<typeof importLimits> = {},
): Promise<Map<string, Blob>> {
  const limits = { ...importLimits, ...options }
  if (blob.size > limits.maxTotal) throw new Error(`ZIP 大小超过 ${limits.maxTotal / MiB} MiB 限制`)
  const data = await blob.arrayBuffer()
  const directory = readDirectory(data, limits)
  const zip = await JSZip.loadAsync(data)
  const files = new Map<string, Blob>()
  for (const entry of Object.values(zip.files)) {
    const path = safePath((entry.unsafeOriginalName ?? entry.name).replace(/[/\\]$/, ''))
    const meta = directory.get(path)
    if (!meta) throw new Error('ZIP 本地文件名与目录不符或条目重复')
    directory.delete(path)
    if (!entry.dir) files.set(path, await readEntry(entry, meta))
  }
  if (directory.size) throw new Error('ZIP 文件缺失或路径重复')
  return files
}
