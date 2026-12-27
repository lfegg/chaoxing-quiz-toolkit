// Distinguish these files from the legacy Electron builds. Tauri's release EXE embeds the entire Web UI.
const { copyFileSync, mkdirSync, readdirSync, statSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { version } = require('../package.json')

const root = resolve(__dirname, '..')
const release = join(root, 'src-tauri', 'target', 'release')
const nsis = join(release, 'bundle', 'nsis')
const installers = readdirSync(nsis).filter((file) => file.endsWith('_' + version + '_x64-setup.exe'))
if (installers.length !== 1) throw Error('未找到当前版本的 x64 NSIS 安装包')
const output = join(root, '..', 'release')
mkdirSync(output, { recursive: true })
for (const [kind, source] of [
  ['Portable', join(release, 'shiti.exe')],
  ['Setup', join(nsis, installers[0])],
]) {
  const name = 'Shiti-Tauri-' + kind + '-' + version + '-x64.exe'
  const target = join(output, name)
  copyFileSync(source, target)
  console.log(name, (statSync(target).size / 1024 / 1024).toFixed(2), 'MiB')
}
