import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests/web',
  outputDir: './node_modules/.cache/playwright',
  retries: 0,
  workers: 2,
  timeout: 35000,
  use: {
    baseURL: 'http://127.0.0.1:18782',
    channel: process.env.QUIZ_BROWSER || 'chrome',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: process.env.QUIZ_PREVIEW === '1' ? 'npm run preview -- --port 18782' : 'npm run dev -- --port 18782',
    url: 'http://127.0.0.1:18782',
    reuseExistingServer: false,
  },
})
