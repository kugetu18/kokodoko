import { defineConfig, devices } from '@playwright/test';

// 試験専用の開発サーバーの番号。手元で動かしている開発サーバー（3000）と取り合わないよう、別の番号にする
const PORT = 3210;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  // 保存先がメモリ上で、試験どうしでサーバーを共有するので、1 本ずつ順に走らせる
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    navigationTimeout: 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    // 動きの完了待ちで試験が揺れないよう、アニメーションを減らす設定で動かす
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Pixel 7'] },
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT}`,
    url: `${BASE_URL}/api/health`,
    timeout: 120_000,
    // 手元で動いている別の開発サーバーに、試験のデータを書き込まないため、いつも新しく起動する
    reuseExistingServer: false,
    env: {
      // 保存先はすべてメモリ上。外部のサービスにも AI にも接続しない
      DATA_STORE: 'memory',
      BLOB_STORE: 'memory',
      KNOWLEDGE_SEARCH: 'memory',
      NEXT_TELEMETRY_DISABLED: '1',
      // 空にすると、.env.local に値があっても上書きされず、認証が「開発で未設定なら通す」状態になる
      ADMIN_OAUTH_CLIENT_ID: '',
      ADMIN_OAUTH_CLIENT_SECRET: '',
      ADMIN_SESSION_SECRET: '',
      ADMIN_ALLOWED_EMAILS: '',
      APP_ORIGIN: '',
    },
  },
});
