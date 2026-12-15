/**
 * LlmProvider の偽実装（テスト専用。本番のコードからは import しない）。
 *
 * 外部への接続はしない。env も読まない。
 * cacheablePrefix を渡されたときも使い回しはしない（リクエストは calls にそのまま記録する）。
 * 結果の prefixCache.status は `options.prefixCache`（既定 'unsupported'）。
 */
import type {
  GenerateRequest,
  GenerateResult,
  LlmProvider,
  PrefixCacheStatus,
  TokenUsage,
} from './types';

export type FakeLlmResponse = GenerateResult | string | Error;

export interface FakeLlmOptions {
  /**
   * 呼び出しのたびに呼ばれる。文字列なら text として返し、Error なら reject する。
   * 配列を渡すと index 番目の応答を返し、配列の長さを超えた呼び出しは Error で reject する。
   */
  respond:
    | ((req: GenerateRequest, index: number) => FakeLlmResponse)
    | readonly FakeLlmResponse[];
  /** cacheablePrefix を渡されたときに返す状態。既定は 'unsupported'（連結して扱う）。 */
  prefixCache?: PrefixCacheStatus;
}

export interface FakeLlmProvider extends LlmProvider {
  /** 受け取ったリクエストの記録（プロンプトの検証用）。 */
  readonly calls: GenerateRequest[];
}

function zeroUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    toolInputTokens: 0,
    cachedInputTokens: 0,
    totalTokens: 0,
  };
}

export function createFakeLlmProvider(options: FakeLlmOptions): FakeLlmProvider {
  const calls: GenerateRequest[] = [];
  const { respond } = options;

  function pick(request: GenerateRequest, index: number): FakeLlmResponse {
    if (typeof respond === 'function') return respond(request, index);
    if (index >= respond.length) {
      return new Error(
        `FakeLlmProvider: 想定外の呼び出しです（${index + 1} 回目。想定は ${respond.length} 回まで）`,
      );
    }
    return respond[index];
  }

  return {
    calls,
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const index = calls.length;
      calls.push(request);
      const response = pick(request, index);
      if (response instanceof Error) throw response;

      const result: GenerateResult =
        typeof response === 'string'
          ? { text: response, finishReason: 'stop', usage: null }
          : { ...response };
      if (request.cacheablePrefix && !result.prefixCache) {
        result.prefixCache = { status: options.prefixCache ?? 'unsupported', ref: null };
      }
      return result;
    },
  };
}

/** よく使う形の補助: 固定の JSON を返す結果を作る。usage は省略した項目を 0 で埋める。 */
export function jsonResult(value: unknown, usage?: Partial<TokenUsage>): GenerateResult {
  return {
    text: JSON.stringify(value),
    finishReason: 'stop',
    usage: { ...zeroUsage(), ...usage },
  };
}
