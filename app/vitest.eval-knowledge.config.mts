// eval-knowledge（app/scripts/eval-knowledge/）の実行用。通常の `npm test` には入らない。
// 起動は `npm run eval:knowledge -- ...`（scripts/eval-knowledge/cli.mjs が env を写してから、この設定で vitest を起動する）。
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['scripts/eval-knowledge/*.eval-knowledge.ts'],
    testTimeout: 0,
    hookTimeout: 0,
    fileParallelism: false,
    restoreMocks: true,
  },
});
