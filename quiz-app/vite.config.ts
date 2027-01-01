import { defineConfig } from 'vitest/config'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

// Serve the same Adobe character maps offline in the browser and WebView2.
const cmapDir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps')
const cmaps = new Set(readdirSync(cmapDir))

export default defineConfig(({ mode }) => ({
  base: './',
  build: { outDir: mode === 'desktop' ? 'dist-tauri' : 'dist' },
  plugins: [
    // Tauri applies its own CSP (including IPC) to packaged assets. Keep
    // the browser build separate, without access to native IPC origins.
    {
      name: 'shiti-desktop-csp',
      transformIndexHtml(html) {
        return mode === 'desktop' || process.env.TAURI_ENV_PLATFORM
          ? html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i, '')
          : html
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
  ],
  server: {
    host: '127.0.0.1',
    port: 18781,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/dist-tauri/**'] },
  },
  preview: { host: '127.0.0.1', port: 18781, strictPort: true },
  test: { include: ['tests/unit/**/*.test.{ts,tsx}'] },
}))
