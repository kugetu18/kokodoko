/**
 * ナレッジ検索境界（KnowledgeSearch）の入口。
 *
 * 呼び出し側は関数の中で `getKnowledgeSearch()` を呼ぶ（モジュールのトップレベルでは呼ばない）。
 * 本番実装は初回呼び出し時に遅延生成してキャッシュする。環境変数を読むのはこの取得関数の中だけ
 * （`next build` は環境変数・認証情報なしで通る必要がある）。
 *
 * 実装は環境変数 KNOWLEDGE_SEARCH（hybrid / vertex / memory、既定 hybrid）で選ぶ。hybrid は BM25 ＋ 埋め込みの
 * ハイブリッド検索で、EMBEDDING_PROVIDER（gemini / none）が必須。memory は開発・テスト専用で、
 * 本番（NODE_ENV=production）では選べない。値の検証も最初の呼び出しで行い、失敗した生成はキャッシュしない。
 *
 * テストは `__setKnowledgeSearchForTest(createMemoryKnowledgeSearch(...))` で差し替え、
 * afterEach で `__setKnowledgeSearchForTest(null)` に戻す。
 */
import { getBlobStore } from '@/lib/blob';
import { getRepositories } from '@/lib/data';
import { assertDevOnlySelection } from '@/lib/devOnly';
import { getEmbeddingClient } from '@/lib/embedding';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { createHybridKnowledgeSearch } from './hybridKnowledgeSearch';
import { createMemoryKnowledgeSearch } from './memory';
import type { KnowledgeSearch } from './types';
import { createDefaultVertexKnowledgeSearch } from './vertexKnowledgeSearch';

export type * from './types';
export { KnowledgeSearchError } from './types';
export { GENERIC_UPSERT_FAILURE_MESSAGE } from './messages';

let override: KnowledgeSearch | null = null;
let cached: KnowledgeSearch | null = null;

function createVertexSelected(): KnowledgeSearch {
  // Vertex は BlobStore に書いた metadata を gs://{バケット}/… で取り込むので、BlobStore も GCS で同じバケットでなければならない。
  if (env.blobStore !== 'gcs') {
    throw new Error(
      'KNOWLEDGE_SEARCH=vertex は BLOB_STORE=gcs が必要です。開発でメモリ実装を使うなら KNOWLEDGE_SEARCH=memory を指定してください。',
    );
  }
  const gcsBucket = env.gcsBucket;
  const vertexBucket = env.vertexSearchBucket;
  if (vertexBucket !== undefined && vertexBucket !== gcsBucket) {
    // 例外文言は利用者向けの応答・運用画面まで届くので、バケット名の値は含めず、ログにだけ出す。
    void logger.warn({ event: 'search.bucket_mismatch', vertexSearchBucket: vertexBucket, gcsBucket });
    throw new Error(
      'VERTEX_SEARCH_BUCKET と GCS_BUCKET が一致しません。Vertex AI Search は BlobStore と同じバケットを使います。',
    );
  }
  return createDefaultVertexKnowledgeSearch({
    projectId: env.vertexSearchProjectId,
    location: env.vertexSearchLocation,
    dataStoreId: env.vertexSearchDataStoreId,
    bucketName: vertexBucket ?? gcsBucket,
    getBlobStore,
  });
}

function createHybridSelected(): KnowledgeSearch {
  // 埋め込みの設定が無い・不正なら getEmbeddingClient() が throw する（生成は失敗し、キャッシュされない）。
  return createHybridKnowledgeSearch({
    store: getRepositories().knowledgeIndex,
    embedding: getEmbeddingClient(),
    getBlobStore,
  });
}

function createSelectedKnowledgeSearch(): KnowledgeSearch {
  const selector = env.knowledgeSearch;
  switch (selector) {
    case 'hybrid':
      return createHybridSelected();
    case 'vertex':
      return createVertexSelected();
    case 'memory':
      assertDevOnlySelection('KNOWLEDGE_SEARCH', 'memory', 'hybrid');
      return createMemoryKnowledgeSearch([], { getBlobStore, indexOnUpsert: true });
    default:
      throw new Error(`KNOWLEDGE_SEARCH の値が不正です（"${selector}"）。hybrid / vertex / memory のいずれかを指定してください。`);
  }
}

export function getKnowledgeSearch(): KnowledgeSearch {
  if (override) return override;
  if (!cached) {
    cached = createSelectedKnowledgeSearch();
  }
  return cached;
}

/** テスト専用。null を渡すと本番実装に戻し、生成済みのキャッシュも捨てる。本番（NODE_ENV=production）では throw する。 */
export function __setKnowledgeSearchForTest(search: KnowledgeSearch | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setKnowledgeSearchForTest must not be called in production');
  }
  override = search;
  if (search === null) cached = null;
}
