import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  base: './',
  plugins: [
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
    watch: { ignored: ['**/dist-desktop/**', '**/out/**', '**/test-results/**'] },
  },
  preview: { host: '127.0.0.1', port: 18781, strictPort: true },
  test: { include: ['tests/**/*.test.{ts,tsx}'] },
})
