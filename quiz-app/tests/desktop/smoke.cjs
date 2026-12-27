// Run from quiz-app after building the application (never pass the installer).
'use strict'

const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const { mkdtemp, mkdir, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { basename, dirname, join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')
const { chromium, expect } = require('@playwright/test')
const JSZip = require('jszip')

const release = resolve(__dirname, '../../src-tauri/target/release/shiti.exe')
const exe = process.argv[2] === '--portable'
  ? resolve(__dirname, '../../../release/Shiti-Tauri-Portable-' + require('../../package.json').version + '-x64.exe')
  : release
const title = '合成桌面回归题库'
const stem = '请填写本地练习的合成答案。'
const draft = '测试草稿将在重新打开后显示'
const input = JSON.stringify({
  meta: { schema_version: '1.1.0', chapter_title: title, total_questions: 1 },
  questions: [{ index: 1, type: 'short', stem, options: [], correct_answer: '合成参考', user_answer: '' }],
})

// Port 0 and a new DevToolsActivePort file under our own WebView2 profile keep
// the test isolated, even if the user has a different instance already running.
async function attach(proc, portFiles) {
  for (let i = 0; i < 150; i++) {
    if (proc.exitCode !== null) throw Error('Desktop exited with code ' + proc.exitCode)
    for (const file of portFiles) {
      const value = await readFile(file, 'utf8').catch(() => '')
      const [port, path] = value.trim().split(/\r?\n/)
      if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\da-f-]+$/i.test(path)) {
        return chromium.connectOverCDP('ws://127.0.0.1:' + port + path, { timeout: 12_000 })
      }
    }
    await delay(200)
  }
  throw Error('No WebView2 debugging endpoint in the temporary profile')
}

async function withDesktop(profile, run) {
  await mkdir(profile, { recursive: true })
  const portFiles = [profile, join(profile, 'EBWebView')].map((dir) => join(dir, 'DevToolsActivePort'))
  for (const path of portFiles) await rm(path, { force: true })
  const proc = spawn(exe, [], {
    cwd: dirname(exe),
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-background-networking',
    },
  })
  await new Promise((ok, fail) => proc.once('spawn', ok).once('error', fail))
  const ended = new Promise((ok) => proc.once('exit', ok))
  let browser
  try {
    browser = await attach(proc, portFiles)
    const context = browser.contexts()[0]
    const page = context.pages()[0] || (await context.waitForEvent('page', { timeout: 15_000 }))
    page.setDefaultTimeout(12_000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.waitForURL(/^https?:\/\/tauri\.localhost\//, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.brand-code')).toHaveText('SHITI / LOCAL', { timeout: 15_000 })
    assert.equal(await page.evaluate(() => window.isSecureContext && !!window.__TAURI_INTERNALS__), true)
    await run(page)
    assert.deepEqual(errors, [])
    assert.deepEqual(await page.locator('.toast.error').allTextContents(), [])
  } finally {
    await browser?.close().catch(() => {})
    if (proc.exitCode === null) {
      // Ask Windows to close only the host process we spawned. Let WebView2
      // flush IndexedDB before opening this profile again.
      await promisify(execFile)(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + proc.pid + ').CloseMainWindow()'],
        { windowsHide: true, timeout: 5000 },
      ).catch(() => {})
      await Promise.race([ended, delay(6000, null, { ref: false })])
      if (proc.exitCode === null) {
        proc.kill()
        await ended
        throw Error('Desktop did not exit normally')
      }
    }
  }
}

// Exercise the live Rust commands first. These invalid requests must fail
// before any filesystem operation, native picker or external browser launch.
async function bridgeChecks(page) {
  for (const [cmd, args, expected] of [
    ['open_external', { url: 'ftp://example.invalid/' }, /HTTPS/],
    ['begin_save', { name: '../demo.zip', size: 1 }, /无效/],
    ['read_chunk', { handle: 'not-a-selection' }, /请选择文件/],
    ['select_files', { mode: 'invalid' }, /无效/],
  ]) {
    const error = await page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args).then(() => '', String),
      [cmd, args],
    )
    assert.ok(error, cmd + ' accepted invalid input')
    assert.match(error, expected)
  }
}

// Mock only the successful file transfers in this WebView. Capture the actual
// IPC payloads, without changing the production application or clicking system dialogs.
async function mockFiles(page, name, bytes) {
  await page.evaluate(
    ({ name, base64 }) => {
      const selected = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
      const original = window.fetch
      const ok = (data) =>
        new Response(data instanceof Uint8Array ? data : JSON.stringify(data), {
          headers: {
            'Tauri-Response': 'ok',
            'Content-Type': data instanceof Uint8Array ? 'application/octet-stream' : 'application/json',
          },
        })
      const handle = crypto.randomUUID()
      const sourceId = crypto.randomUUID()
      let output,
        offset,
        cursor = 0
      window.savedFiles = {}
      window.fetch = async (resource, options) => {
        const url = new URL(resource, location.href)
        if (url.hostname !== 'ipc.localhost') return original(resource, options)
        const data = options.body
        switch (url.pathname) {
          case '/select_files':
            if (JSON.parse(data).mode !== (name.endsWith('.zip') ? 'backup' : 'files')) break
            return ok([{ sourceId, relativePath: name, handle, size: selected.length }])
          case '/read_chunk':
            if (JSON.parse(data).handle !== handle || cursor >= selected.length) break
            const chunk = selected.slice(cursor, cursor + 1024)
            cursor += chunk.length
            return ok(chunk)
          case '/begin_save':
            output = JSON.parse(data)
            offset = 0
            output.bytes = new Uint8Array(output.size)
            return ok(handle)
          case '/write_chunk':
            if (options.headers.get('x-shiti-handle') !== handle) break
            output.bytes.set(new Uint8Array(data), offset)
            offset += data.byteLength
            if (offset === output.size) window.savedFiles[output.name.split('.').pop()] = output.bytes
            return ok(null)
          case '/cancel_transfer':
            return ok(null)
          default:
            return original(resource, options)
        }
        return new Response('Invalid transfer', { headers: { 'Content-Type': 'text/plain' } })
      }
    },
    { name, base64: bytes.toString('base64') },
  )
}

const button = (page, name) => page.getByRole('button', { name }).first()
const draftArea = (page) => page.getByRole('textbox', { name: '作答', exact: true })

async function checkDraft(page) {
  await expect(page.locator('.stem')).toHaveText(stem, { timeout: 12_000 })
  await expect(draftArea(page)).toHaveValue(draft)
}

async function openMenu(page, name) {
  if (!(await button(page, name).isVisible())) await button(page, '切换题库栏').click()
  await button(page, name).click()
}

async function backup(page, label, extension) {
  await openMenu(page, '备份与恢复')
  await button(page, label).click()
  await page.waitForFunction((key) => !!window.savedFiles[key], extension)
  return Buffer.from(await page.evaluate((key) => [...window.savedFiles[key]], extension))
}

async function exercise(root) {
  const first = join(root, 'first')
  let full
  await withDesktop(first, async (page) => {
    await expect(page.getByRole('img', { name: '二叉树' })).toBeVisible({ timeout: 15_000 })
    await bridgeChecks(page)
    await mockFiles(page, '合成题库.json', Buffer.from(input))
    await openMenu(page, /导入题库/)
    await button(page, /选择 JSON/).click()
    await button(page, '确认导入').click()
    await expect(page.locator('.stem')).toHaveText(stem)
    await draftArea(page).fill(draft)
    await expect(page.locator('.saved')).toHaveText('已保存')
    full = await backup(page, /完整备份 ZIP/, 'zip')
    const progress = JSON.parse(await backup(page, /学习进度 JSON/, 'json'))
    const row = progress.data.banks.find((b) => b.bank.title === title)
    assert.equal(row.sessions[0].items[0].answer, draft)
    const zip = await JSZip.loadAsync(full)
    assert.equal(await zip.file('banks/' + row.bank.id + '/original.json').async('string'), input)
  })
  console.log('PASS Tauri WebView2, native command validation, import and backup (mock file transfers)')
  await withDesktop(first, checkDraft)
  console.log('PASS relaunch with persisted draft')
  await withDesktop(join(root, 'second'), async (page) => {
    await expect(page.getByRole('img', { name: '二叉树' })).toBeVisible({ timeout: 15_000 })
    await mockFiles(page, '备份.zip', full)
    await openMenu(page, '备份与恢复')
    await button(page, '从备份恢复').click()
    await button(page, '确认恢复').click()
    await checkDraft(page)
  })
  console.log('PASS full restore to a second isolated profile')
}

async function main() {
  assert.equal(process.platform, 'win32')
  assert.doesNotMatch(basename(exe), /setup|installer/i)
  // Never open a stale executable with the user's data.
  if (exe !== release) {
    assert.ok(
      (await readFile(release)).equals(await readFile(exe)),
      'Expected a copy of the current Tauri release. Run npm run package:win first.',
    )
  }
  const temp = resolve(tmpdir())
  const root = await mkdtemp(join(temp, 'shiti-webview2-'))
  try {
    await exercise(root)
  } finally {
    assert.equal(dirname(resolve(root)), temp)
    assert.match(basename(root), /^shiti-webview2-[a-zA-Z0-9]+$/)
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
