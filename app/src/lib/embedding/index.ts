/**
 * 埋め込み境界（EmbeddingClient）の入口。
 *
 * 呼び出し側は関数の中で `getEmbeddingClient()` を呼ぶ（モジュールのトップレベルでは呼ばない）。
 * 本番実装は初回呼び出し時に遅延生成してキャッシュする。env もこの関数の中でだけ読む
 * （CI の build は環境変数・認証情報なしで通る必要がある）。
 *
 * 実装は env.embeddingProvider（EMBEDDING_PROVIDER。既定なし）で選ぶ: gemini / none。
 * 未設定・未知の値は最初の呼び出しで throw する（失敗した生成はキャッシュしない）。
 * none は null（埋め込みを使わない設定。呼び出し側は埋め込み無しの動作に落とす）で、これもキャッシュする。
 * 生成したときに 1 回だけ info ログ `embedding.provider_selected` を出す
 * （接続先のホスト `endpointHost` も出す。プロジェクト ID は出さない）。
 *
 * テストは `__setEmbeddingClientForTest(createFakeEmbeddingClient(...))` で差し替え、
 * afterEach で `__setEmbeddingClientForTest(null)` に戻す。
 */
import { env } from '@/lib/env';
import { describeGeminiEndpointHost } from '@/lib/gcp/vertexEndpoint';
import { logger } from '@/lib/logger';
import { createDefaultGeminiEmbeddingClient } from './geminiEmbeddingClient';
import type { EmbeddingClient } from './types';

export type * from './types';
export { EmbeddingError } from './types';

let override: EmbeddingClient | null = null;
let cached: EmbeddingClient | null = null;
/** none（null）を選んだことをキャッシュしたか。cached が null のままでも「生成済み」と区別するため。 */
let cachedNone = false;

interface SelectedEmbeddingClient {
  client: EmbeddingClient | null;
  provider: 'gemini' | 'none';
  model: string | null;
  dimensions: number | null;
  endpointHost: string | null;
}

function createSelectedEmbeddingClient(): SelectedEmbeddingClient {
  const selector = env.embeddingProvider;
  switch (selector) {
    case undefined:
      throw new Error(
        'EMBEDDING_PROVIDER を指定してください（gemini / none）。ハイブリッド検索では必須です',
      );
    case 'none':
      return { client: null, provider: 'none', model: null, dimensions: null, endpointHost: null };
    case 'gemini': {
      const model = env.embeddingModel;
      if (model === undefined) throw new Error('EMBEDDING_MODEL を指定してください');
      const projectId = env.geminiProjectId;
      const location = env.geminiLocation;
      const dimensions = env.embeddingDimensions;
      const client = createDefaultGeminiEmbeddingClient({
        projectId,
        location,
        model,
        ...(dimensions !== undefined ? { dimensions } : {}),
      });
      return {
        client,
        provider: 'gemini',
        model,
        dimensions: dimensions ?? null,
        endpointHost: describeGeminiEndpointHost(location),
      };
    }
    default:
      throw new Error(
        `EMBEDDING_PROVIDER の値が不正です（"${selector}"）。gemini / none のいずれかを指定してください。`,
      );
  }
}

/** 生成したときに 1 回だけ出す。getEmbeddingClient() の同期性を保つため await しない（失敗しても reject を握りつぶす）。 */
function logProviderSelected(selected: SelectedEmbeddingClient): void {
  void logger
    .info({
      event: 'embedding.provider_selected',
      provider: selected.provider,
      model: selected.model,
      dimensions: selected.dimensions,
      endpointHost: selected.endpointHost,
    })
    .catch(() => {});
}

export function getEmbeddingClient(): EmbeddingClient | null {
  if (override) return override;
  if (!cached && !cachedNone) {
    const selected = createSelectedEmbeddingClient();
    cached = selected.client;
    cachedNone = selected.client === null;
    logProviderSelected(selected);
  }
  return cached;
}

/** テスト専用。null を渡すと本番実装に戻す（生成済みの実装も捨て、次の getEmbeddingClient() で作り直す）。本番（NODE_ENV=production）では throw する。 */
export function __setEmbeddingClientForTest(client: EmbeddingClient | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setEmbeddingClientForTest must not be called in production');
  }
  override = client;
  if (client === null) {
    cached = null;
    cachedNone = false;
  }
}
