// The portable executable is an NSIS launcher. Attach to its Chromium child
// using a fresh temporary profile instead of treating the launcher as Electron.
const { chromium, expect } = require('@playwright/test')
const { spawn } = require('node:child_process')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const exe = resolve(process.argv[2] || 'dist-desktop/Shiti-Portable-1.0.0-x64.exe')

async function run(profile, resume) {
  const proc = spawn(
    exe,
    ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-background-networking'],
    { windowsHide: true, stdio: 'ignore' },
  )
  const ended = new Promise((done, reject) => {
    proc.once('exit', done)
    proc.once('error', reject)
  })
  const portFile = join(profile, 'DevToolsActivePort')
  let browser
  try {
    let port
    for (let i = 0; i < 180 && proc.exitCode === null; i++) {
      port = await readFile(portFile, 'utf8').then(
        (data) => parseInt(data),
        () => 0,
      )
      if (port) break
      await delay(250)
    }
    if (!port) throw Error('No isolated Chromium port from launcher, exit ' + proc.exitCode)
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    const context = browser.contexts()[0]
    const page = context.pages()[0] || (await context.waitForEvent('page'))
    await expect(page.getByRole('img', { name: '二叉树' })).toBeVisible({ timeout: 20000 })
    const choice = page.getByRole('button', { name: '选项 B' })
    if (!resume) await choice.click()
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.saved')).toHaveText('已保存')
    console.log('PASS portable ' + (resume ? 'draft restored after relaunch' : 'first run and answer'))
  } finally {
    if (browser) {
      const client = await browser.newBrowserCDPSession()
      await client.send('Browser.close').catch(() => {})
      await browser.close()
    }
    if (proc.exitCode === null) {
      await Promise.race([ended, delay(8000, undefined, { ref: false })])
      if (proc.exitCode === null) proc.kill()
    }
    await rm(portFile, { force: true })
  }
}
async function main() {
  const profile = await mkdtemp(join(tmpdir(), 'shiti-portable-'))
  try {
    await run(profile, false)
    await run(profile, true)
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
