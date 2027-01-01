import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const appRoot = dirname(fileURLToPath(import.meta.url))
// Serve the same Adobe character maps offline in the browser and WebView2.
const cmapDir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps')
const cmaps = new Set(readdirSync(cmapDir))

function serviceWorker(version: string, files: string[]) {
  return `const VERSION = ${JSON.stringify(version)}
const CACHE = 'shiti-pwa-' + VERSION
const PRECACHE = ${JSON.stringify(files)}
const INDEX = new URL('index.html', self.location.href).href

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      await cache.addAll(PRECACHE.map((path) => new URL(path, self.location.href).href))
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys.filter((key) => key.startsWith('shiti-pwa-') && key !== CACHE).map((key) => caches.delete(key)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  // Model APIs and other cross-origin requests never enter the app cache.
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE)
        return (await cache.match(INDEX, { ignoreVary: true })) || Response.error()
      }),
    )
    return
  }
  if (request.headers.has('range')) return
  event.respondWith(
    (async () => {
      // Vite marks module scripts and styles as crossorigin; ignore the
      // resulting Vary: Origin header when serving the precached response.
      const cached = await caches.match(request, { ignoreVary: true })
      if (cached) return cached
      return fetch(request)
    })(),
  )
})
`
}

// Build-time precache of every web asset, including lazy chunks, PDF worker,
// fonts and character maps. Tauri keeps its bundled assets and custom CSP.
function offlinePlugin(outDir: string): Plugin {
  return {
    name: 'shiti-pwa-offline',
    apply: 'build',
    closeBundle() {
      if (!existsSync(outDir)) return
      const files: string[] = []
      const visit = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name)
          if (entry.isDirectory()) visit(full)
          else if (entry.isFile()) {
            const path = relative(outDir, full).split(sep).join('/')
            if (path !== 'sw.js' && !path.endsWith('.map')) files.push(path)
          }
        }
      }
      visit(outDir)
      files.sort()
      const hash = createHash('sha256')
      for (const file of files) {
        hash.update(file)
        hash.update('\0')
        hash.update(readFileSync(join(outDir, file)))
      }
      writeFileSync(join(outDir, 'sw.js'), serviceWorker(hash.digest('hex').slice(0, 16), files))
    },
  }
}

export default defineConfig(({ mode }) => {
  const desktop = mode === 'desktop' || !!process.env.TAURI_ENV_PLATFORM
  const outDir = resolve(appRoot, desktop ? 'dist-tauri' : 'dist')
  return {
    base: './',
    build: { outDir: desktop ? 'dist-tauri' : 'dist' },
    plugins: [
      // Tauri applies its own CSP (including IPC) to packaged assets. Keep
      // the browser build separate, without access to native IPC origins.
      {
        name: 'shiti-desktop-csp',
        transformIndexHtml(html) {
          return desktop ? html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i, '') : html
        },
      },
      {
        name: 'pdf-character-maps',
        configureServer(server) {
          server.middlewares.use('/cmaps', (req, res, next) => {
            const name = req.url?.slice(1) || ''
            if (!cmaps.has(name)) return next()
            res.setHeader('Content-Type', 'application/octet-stream')
            res.end(readFileSync(join(cmapDir, name)))
          })
        },
        generateBundle() {
          for (const name of cmaps)
            this.emitFile({
              type: 'asset',
              fileName: 'cmaps/' + name,
              source: readFileSync(join(cmapDir, name)),
            })
        },
      },
      react(),
      tailwind(),
      {
        name: 'dev-fast-refresh',
        apply: 'serve',
        transformIndexHtml: (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
      },
      ...(desktop ? [] : [offlinePlugin(outDir)]),
    ],
    server: {
      host: '127.0.0.1',
      port: 18781,
      strictPort: true,
      watch: { ignored: ['**/src-tauri/**', '**/dist-tauri/**'] },
    },
    preview: { host: '127.0.0.1', port: 18781, strictPort: true },
    test: { include: ['tests/unit/**/*.test.{ts,tsx}'] },
  }
})
