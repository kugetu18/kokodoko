/**
 * LLM アダプタ（OpenAI・Anthropic）が SDK の例外を包み直すエラー。
 * message は来館者に返してよい中立の文言で、SDK の文言や内部情報を含まない。
 * 詳細は kind・status・cause からログに残す。
 */

/** ログ用の分類。 */
export type LlmProviderErrorKind =
  | 'rate_limit'
  | 'quota'
  | 'bad_request'
  | 'overloaded'
  | 'timeout'
  | 'unknown';

export interface LlmProviderErrorOptions {
  kind?: LlmProviderErrorKind;
  /** HTTP ステータス。取得できなければ undefined。 */
  status?: number;
  /** 元の例外（ログ用。来館者には返さない）。 */
  cause?: unknown;
}

export class LlmProviderError extends Error {
  readonly kind: LlmProviderErrorKind;
  readonly status: number | undefined;
  readonly cause: unknown;

  constructor(options: LlmProviderErrorOptions = {}) {
    super(
      options.status !== undefined
        ? `生成サービスの呼び出しに失敗しました（HTTP ${options.status}）`
        : '生成サービスの呼び出しに失敗しました',
    );
    this.name = 'LlmProviderError';
    this.kind = options.kind ?? 'unknown';
    this.status = options.status;
    this.cause = options.cause;
  }
}
