/**
 * BlobStore の取得口。呼び出しは関数の中で行い、モジュールのトップレベルでは呼ばない
 * （CI の build は認証情報・環境変数なしで通る必要がある）。
 *
 * 実装は環境変数 BLOB_STORE（gcs / memory、既定 gcs）で選ぶ。memory は開発・テスト専用で、
 * 本番（NODE_ENV=production）では選べない。値の検証も最初の呼び出しで行い、失敗した生成はキャッシュしない。
 */
import { assertDevOnlySelection } from '@/lib/devOnly';
import { env } from '@/lib/env';
import { createGcsBlobStore } from './gcsBlobStore';
import { createMemoryBlobStore } from './memory';
import type { BlobStore } from './types';

export type * from './types';
export { InvalidBlobKeyError, assertValidBlobKey } from './types';

let cachedStore: BlobStore | null = null;
let overrideStore: BlobStore | null = null;

/**
 * memory の保存先は、モジュールの変数ではなく globalThis に置く。開発サーバー（next dev）は、ルートを初めて組み立てる
 * ときなどにモジュールを読み込み直し、モジュールの変数を作り直すので、変数に置くと登録したファイルが空に戻るため。
 * 置くのは memory のときだけで、gcs はデータを外に持つので、モジュールの変数に持つ（モジュールごとに生成する）。
 * memory の保存先は開発サーバーを止めるまで残る。開発中に BLOB_STORE を変えたり memory.ts を書き換えたりしたときは、
 * 再起動するまで前の保存先が使われることがあるので、再起動してから確かめる。
 */
const MEMORY_STORE_KEY = Symbol.for('kokodoko.blob.memoryStore');

function memoryHolder(): Record<symbol, BlobStore | undefined> {
  return globalThis as unknown as Record<symbol, BlobStore | undefined>;
}

function createSelectedBlobStore(): BlobStore {
  const selector = env.blobStore;
  switch (selector) {
    case 'gcs':
      return createGcsBlobStore({ bucketName: env.gcsBucket });
    case 'memory':
      assertDevOnlySelection('BLOB_STORE', 'memory', 'gcs');
      return (memoryHolder()[MEMORY_STORE_KEY] ??= createMemoryBlobStore());
    default:
      throw new Error(`BLOB_STORE の値が不正です（"${selector}"）。gcs / memory のいずれかを指定してください。`);
  }
}

export function getBlobStore(): BlobStore {
  if (overrideStore) return overrideStore;
  if (!cachedStore) {
    cachedStore = createSelectedBlobStore();
  }
  return cachedStore;
}

/**
 * テスト専用。null を渡すと本番実装に戻し、生成済みのキャッシュと globalThis の memory の保存先も捨てる。
 * 本番（NODE_ENV=production）では throw する。
 */
export function __setBlobStoreForTest(store: BlobStore | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setBlobStoreForTest は本番では使えません');
  }
  overrideStore = store;
  if (store === null) {
    cachedStore = null;
    delete memoryHolder()[MEMORY_STORE_KEY];
  }
}

/**
 * 本文を文字列で読む。Buffer.toString('utf-8') と同じ結果（BOM を保持）。
 * 存在しなければ null。
 */
export async function getText(store: BlobStore, key: string): Promise<string | null> {
  const bytes = await store.getBytes(key);
  if (bytes === null) return null;
  return Buffer.from(bytes).toString('utf-8');
}
