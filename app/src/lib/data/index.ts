/**
 * データ境界（Repository）の入口。
 *
 * 呼び出し側は関数の中で `getRepositories()` を呼ぶ（モジュールのトップレベルでは呼ばない）。
 * 本番実装は初回呼び出し時に遅延生成してキャッシュする。ビルド時（認証情報なし）に
 * GCP へ接続しないための要件。
 *
 * 実装は環境変数 DATA_STORE（firestore / memory、既定 firestore）で選ぶ。memory は開発・テスト専用で、
 * 本番（NODE_ENV=production）では選べない。値の検証も最初の呼び出しで行い、失敗した生成はキャッシュしない。
 *
 * テストは `__setRepositoriesForTest(createMemoryRepositories(...))` で差し替え、
 * afterEach で `__setRepositoriesForTest(null)` に戻す。
 */
import { assertDevOnlySelection } from '@/lib/devOnly';
import { env } from '@/lib/env';
import { createDefaultFirestoreRepositories } from './firestoreRepositories';
import { createMemoryRepositories } from './memory';
import type { Repositories } from './types';

export type * from './types';
export { NotFoundError } from './types';

let override: Repositories | null = null;
let cached: Repositories | null = null;

/**
 * memory の保存先は、モジュールの変数ではなく globalThis に置く。開発サーバー（next dev）は、ルートを初めて組み立てる
 * ときなどにモジュールを読み込み直し、モジュールの変数を作り直すので、変数に置くと登録したデータが空に戻るため。
 * 置くのは memory のときだけで、firestore はデータを外に持つので、モジュールの変数に持つ（モジュールごとに生成する）。
 * memory の保存先は開発サーバーを止めるまで残る。開発中に DATA_STORE を変えたり memory.ts を書き換えたりしたときは、
 * 再起動するまで前の保存先が使われることがあるので、再起動してから確かめる。
 */
const MEMORY_STORE_KEY = Symbol.for('kokodoko.data.memoryRepositories');

function memoryHolder(): Record<symbol, Repositories | undefined> {
  return globalThis as unknown as Record<symbol, Repositories | undefined>;
}

function createSelectedRepositories(): Repositories {
  const selector = env.dataStore;
  switch (selector) {
    case 'firestore':
      return createDefaultFirestoreRepositories({ projectId: env.firestoreProjectId });
    case 'memory':
      assertDevOnlySelection('DATA_STORE', 'memory', 'firestore');
      return (memoryHolder()[MEMORY_STORE_KEY] ??= createMemoryRepositories());
    default:
      throw new Error(`DATA_STORE の値が不正です（"${selector}"）。firestore / memory のいずれかを指定してください。`);
  }
}

export function getRepositories(): Repositories {
  if (override) return override;
  if (!cached) {
    cached = createSelectedRepositories();
  }
  return cached;
}

/**
 * テスト専用。null を渡すと本番実装に戻し、生成済みのキャッシュと globalThis の memory の保存先も捨てる。
 * 本番（NODE_ENV=production）では throw する。
 */
export function __setRepositoriesForTest(repositories: Repositories | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setRepositoriesForTest must not be called in production');
  }
  override = repositories;
  if (repositories === null) {
    cached = null;
    delete memoryHolder()[MEMORY_STORE_KEY];
  }
}
