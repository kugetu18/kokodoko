// LLM のトークン数（中立の TokenUsage）をログ用の形にまとめ、概算コスト（円）を見積もる。
// 純粋関数のみ。単価は呼び出し側（route）が env から読んで渡す。
import type { TokenUsage } from '@/lib/llm/types';
import type { TokenPrices, UsageSummary } from './types';

/**
 * ログ用のトークン数の要約。キー名は運用ダッシュボードが読むので変えない。
 * usage が取得できなければ null。
 */
export function summarizeUsage(usage: TokenUsage | null): UsageSummary | null {
  if (!usage) return null;
  return {
    promptTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    thoughtTokens: usage.reasoningTokens,
    toolUseTokens: usage.toolInputTokens,
    cachedTokens: usage.cachedInputTokens,
    totalTokens: usage.totalTokens,
    // 値があるときだけ末尾に足す（Gemini のログの形は変えない）。
    ...(usage.cacheWriteInputTokens !== undefined
      ? { cacheWriteTokens: usage.cacheWriteInputTokens }
      : {}),
    ...(usage.reasoningIncludedInOutput !== undefined
      ? { reasoningInOutput: usage.reasoningIncludedInOutput }
      : {}),
  };
}

/**
 * 1 回の生成の概算コスト（円）。
 * 出力 = outputTokens + reasoningTokens。入力 = inputTokens + toolInputTokens。
 * キャッシュ読み・書きの単価が両方あるときだけ、キャッシュ分を別単価にする:
 *   uncached = max(0, 入力 − cachedInputTokens − (cacheWriteInputTokens ?? 0))
 *   USD = (uncached × in + cached × cachedIn + write × writeIn + 出力 × out) / 1e6
 * それ以外は、キャッシュ割引の補正をしない従来の式（運用ダッシュボードの値の連続性を保つため、演算順序も変えない）。
 */
export function estimateCostJpy(usage: TokenUsage | null, prices: TokenPrices): number {
  if (!usage) return 0;
  const inputTokens = usage.inputTokens + usage.toolInputTokens;
  const outputTokens = usage.outputTokens + usage.reasoningTokens;
  const { cachedInputPerMUsd, cacheWritePerMUsd } = prices;
  if (cachedInputPerMUsd !== undefined && cacheWritePerMUsd !== undefined) {
    const cacheWriteTokens = usage.cacheWriteInputTokens ?? 0;
    const uncachedTokens = Math.max(0, inputTokens - usage.cachedInputTokens - cacheWriteTokens);
    const usd =
      (uncachedTokens * prices.inputPerMUsd +
        usage.cachedInputTokens * cachedInputPerMUsd +
        cacheWriteTokens * cacheWritePerMUsd +
        outputTokens * prices.outputPerMUsd) /
      1_000_000;
    return usd * prices.usdJpyRate;
  }
  const inputCostUsd = (inputTokens / 1_000_000) * prices.inputPerMUsd;
  const outputCostUsd = (outputTokens / 1_000_000) * prices.outputPerMUsd;
  return (inputCostUsd + outputCostUsd) * prices.usdJpyRate;
}
