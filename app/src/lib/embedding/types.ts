/**
 * 埋め込み（テキスト → ベクトル）の境界（interface と型だけ。実装は geminiEmbeddingClient.ts、選択は index.ts）。
 *
 * 呼び出し側は `@/lib/embedding` の `getEmbeddingClient()` で受け取る。null は EMBEDDING_PROVIDER=none
 * （埋め込みを使わない設定）で、呼び出し側は埋め込み無しの動作に落とす。
 * purpose は実装側でベンダーの用途指定に写す（Gemini では task type: query → RETRIEVAL_QUERY、
 * document → RETRIEVAL_DOCUMENT）。ベンダーの SDK や型はこの interface に出さない。
 */

export type EmbeddingPurpose = 'query' | 'document';

export interface EmbeddingClient {
  readonly provider: 'gemini'; // 採用ベンダーが増えたらここに足す
  readonly model: string;
  /** EMBEDDING_DIMENSIONS。未設定ならモデル既定で、実際の次元は戻り値の配列長で分かる。 */
  readonly dimensions?: number;
  /** texts と同じ順・同じ件数のベクトルを返す。失敗は EmbeddingError。 */
  embed(texts: readonly string[], purpose: EmbeddingPurpose): Promise<number[][]>;
}

export type EmbeddingErrorKind = 'rate_limit' | 'quota' | 'auth' | 'bad_request' | 'timeout' | 'unknown';

/** 埋め込みの失敗。kind で原因を分類し、詳細は cause に入れる（サーバーのログにだけ出し、利用者には返さない）。 */
export class EmbeddingError extends Error {
  /**
   * 失敗の詳細（応答本文など）。KnowledgeSearchError と同じく自前で持つ
   * （tsconfig の lib が ES2020 で Error の options 引数（ES2022）を型として使えないため）。
   */
  readonly cause?: unknown;
  /** ベンダーの HTTP ステータス（分かる場合だけ）。サーバーのログでの切り分け用（404 / 403 / 5xx など）。 */
  readonly status?: number;

  constructor(
    readonly kind: EmbeddingErrorKind,
    message: string,
    options?: { cause?: unknown; status?: number },
  ) {
    super(message);
    this.name = 'EmbeddingError';
    if (options && 'cause' in options) this.cause = options.cause;
    if (options?.status !== undefined) this.status = options.status;
  }
}
