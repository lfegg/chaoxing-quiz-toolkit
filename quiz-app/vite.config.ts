import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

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
