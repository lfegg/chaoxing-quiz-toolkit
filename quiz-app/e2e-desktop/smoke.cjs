// Build first. Run with node e2e-desktop/smoke.cjs [path/to/packaged-app.exe].
// The optional executable is the app itself, not its NSIS installer.
'use strict'

const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { basename, dirname, join, resolve } = require('node:path')
const { _electron: electron, expect } = require('@playwright/test')
const JSZip = require('jszip')

const project = resolve(__dirname, '..')
const executablePath = process.argv[2] && resolve(process.argv[2])
const title = '合成桌面回归题库'
const stem = '请填写本地练习的合成答案。'
const draft = '测试草稿将在重新打开后显示'
const input = JSON.stringify({
  meta: { schema_version: '1.1.0', chapter_title: title, total_questions: 1 },
  questions: [{ index: 1, type: 'short', stem, options: [], correct_answer: '合成参考', user_answer: '' }],
})

async function withDesktop(profile, run) {
  await mkdir(profile, { recursive: true })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const electronApp = await electron.launch({
    cwd: project,
    env,
    executablePath,
    args: [
      '--user-data-dir=' + profile,
      '--disable-background-networking',
      '--disable-component-update',
      ...(executablePath ? [] : [join(project, 'out/main/index.js')]),
    ],
    timeout: 30_000,
  })
  try {
    const page = await electronApp.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(12_000)
    const settings = await electronApp.evaluate(({ app, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.hide()
      win.setSize(1320, 840)
      const { contextIsolation, sandbox, nodeIntegration } = win.webContents.getLastWebPreferences()
      return { profile: app.getPath('userData'), contextIsolation, sandbox, nodeIntegration }
    })
    assert.equal(resolve(settings.profile), profile, 'Refusing to test outside the isolated profile')
    assert.ok(settings.contextIsolation && settings.sandbox && !settings.nodeIntegration)
    await page.waitForLoadState('domcontentloaded')
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    assert.equal(await page.evaluate(() => typeof window.process), 'undefined')
    await page.waitForFunction(() => !!window.desktopBridge)
    await run(electronApp, page)
    assert.deepEqual(errors, [])
    const warnings = await page.locator('.toast.error').allTextContents()
    assert.deepEqual(warnings, [])
  } finally {
    await electronApp.close()
  }
}

// Stub only Electron's system pickers. Bridge, IPC, path checks, disk I/O,
// IndexedDB, browser code and backup validation all run unmodified.
async function pick(electronApp, openPath, savePath) {
  await electronApp.evaluate(
    ({ dialog }, { openPath, savePath }) => {
      dialog.showOpenDialog = async () => ({ canceled: !openPath, filePaths: openPath ? [openPath] : [] })
      dialog.showSaveDialog = async () => ({ canceled: !savePath, filePath: savePath })
    },
    { openPath, savePath },
  )
}

async function bridgeChecks(electronApp, page, files) {
  await pick(electronApp)
  assert.deepEqual(await page.evaluate(() => window.desktopBridge.openFiles('files')), [])
  assert.equal(
    await page.evaluate(() => window.desktopBridge.saveBackup(new Uint8Array([1]), 'demo.zip')),
    'cancelled',
  )
  await assert.rejects(
    page.evaluate(() => window.desktopBridge.openFiles('invalid')),
    /无效/,
  )
  await assert.rejects(
    page.evaluate(() => window.desktopBridge.openExternal('ftp://example.invalid/')),
    /HTTPS/,
  )
  await assert.rejects(
    page.evaluate(() => window.desktopBridge.saveBackup(new Uint8Array([1]), '../demo.zip')),
    /无效/,
  )
  // Ensure IPC chunks are concatenated in order across the 4 MiB boundary.
  await pick(electronApp, files.folder, files.chunk)
  const info = await page.evaluate(async () => {
    const selected = await window.desktopBridge.openFiles('directory')
    const { bytes, relativePath } = selected.find((f) => f.relativePath.endsWith('.png'))
    const status = await window.desktopBridge.saveBackup(bytes, '分块测试.zip')
    return {
      relativePath,
      status,
      count: selected.length,
      groups: new Set(selected.map((f) => f.sourceId)).size,
    }
  })
  assert.deepEqual(info, { relativePath: '图片/合成.png', status: 'saved', count: 2, groups: 1 })
  assert.ok((await readFile(files.chunk)).equals(await readFile(files.image)))
}

const button = (page, name) => page.getByRole('button', { name }).first()
const draftArea = (page) => page.getByRole('textbox', { name: '作答', exact: true })

async function checkDraft(page) {
  await expect(page.locator('.stem')).toHaveText(stem, { timeout: 12_000 })
  await expect(draftArea(page)).toHaveValue(draft)
}

async function exercise(root) {
  const folder = join(root, '合成输入')
  const files = {
    folder,
    image: join(folder, '图片', '合成.png'),
    bank: join(folder, '试卷.json'),
    full: join(root, 'full.zip'),
    progress: join(root, 'progress.json'),
    chunk: join(root, 'chunk.zip'),
  }
  await mkdir(dirname(files.image), { recursive: true })
  const marker = Buffer.alloc(4 * 1024 * 1024 + 7, 1)
  marker[marker.length - 1] = 2
  await writeFile(files.image, marker)
  await writeFile(files.bank, input)
  const first = join(root, 'first')
  await withDesktop(first, async (app, page) => {
    await bridgeChecks(app, page, files)
    await pick(app, files.bank)
    await button(page, /导入题库/).click()
    await button(page, /选择 JSON/).click()
    await button(page, '确认导入').click()
    await expect(page.locator('.stem')).toHaveText(stem)
    await draftArea(page).fill(draft)
    for (const [label, file] of [
      [/完整备份 ZIP/, files.full],
      [/学习进度 JSON/, files.progress],
    ]) {
      await pick(app, undefined, file)
      await button(page, '备份与恢复').click()
      await button(page, label).click()
      await expect
        .poll(async () =>
          readFile(file).then(
            (b) => b.length,
            () => 0,
          ),
        )
        .toBeGreaterThan(0)
    }
    const progress = JSON.parse(await readFile(files.progress, 'utf8'))
    const row = progress.data.banks.find((b) => b.bank.title === title)
    assert.equal(row.sessions[0].items[0].answer, draft)
    const full = await JSZip.loadAsync(await readFile(files.full))
    assert.equal(await full.file('banks/' + row.bank.id + '/original.json').async('string'), input)
  })
  console.log('PASS isolated renderer, native file bridge, import and both backup formats')
  await withDesktop(first, async (_, page) => checkDraft(page))
  console.log('PASS relaunch with persisted draft')
  await withDesktop(join(root, 'second'), async (app, page) => {
    await pick(app, files.full)
    await button(page, '备份与恢复').click()
    await button(page, '从备份恢复').click()
    await button(page, '确认恢复').click()
    await checkDraft(page)
  })
  console.log('PASS full restore to a second isolated profile')
}

async function main() {
  const temp = resolve(tmpdir())
  const root = await mkdtemp(join(temp, 'shiti-electron-'))
  try {
    await exercise(root)
  } finally {
    assert.equal(dirname(resolve(root)), temp)
    assert.match(basename(root), /^shiti-electron-[a-zA-Z0-9]+$/)
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
