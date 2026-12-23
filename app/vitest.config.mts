import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // tsconfig.json の "jsx": "preserve" は Next.js のビルド用の設定で、JSX を変換せずに残す。
  // そのままだとカバレッジの計測時に tsx が解析できず、集計から静かに外れるため、
  // vite 側（oxc）で JSX を変換する。
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary'],
      include: ['src/**/*.ts', 'src/**/*.tsx', 'scripts/**/*.ts'],
      // テスト本体と、試験だけが使う補助（偽物や共通の道具。アプリや評価の実行からは読み込まない）は除外する。
      // 補助を数えると、製品のコードの数字が実際より高く出る。
      // page.tsx と layout.tsx は、大半に試験が無いので、今は計測しない。
      // types.ts は、検査の関数やエラーのクラスなど実行されるコードを持つものがあるので除外しない
      // （型だけのファイルは数字に影響しない）。
      exclude: [
        '**/*.test.ts',
        'src/lib/auth/testing.ts',
        'src/lib/search/testing/**',
        'src/components/visitor/hooks/testing.ts',
        'src/app/**/page.tsx',
        'src/app/**/layout.tsx',
      ],
      // しきい値は「組み立て部分」の 8 ファイルだけに設ける（全体のしきい値は設けない）。
      // 組み立て部分は環境変数の値で実装（本物 / 偽物）を選ぶ箇所で、ここが誤っていても
      // 型検査や個別実装の単体テストは通り、本番で動かして初めて気づく種類の誤りになる。
      // そのためこの 8 ファイルでは試験の抜けを許さず、4 項目すべて 100 を求める。
      // グロブ側のしきい値は、perFile を明示しない限り一致したファイルの合算で判定され、
      // 1 ファイルの抜けを他のファイルが隠してしまう。perFile: true でファイルごとに判定する。
      thresholds: {
        'src/lib/{{data,blob,search,llm,embedding,ops}/index,env,devOnly}.ts': {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
          perFile: true,
        },
      },
    },
  },
});
