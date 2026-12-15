import { describe, expect, it } from 'vitest';
import type { TokenUsage } from '@/lib/llm/types';
import { estimateCallCostUsd, findTablePrice, resolvePrice } from './prices';

const usage = (extra: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: 0, outputTokens: 0, reasoningTokens: 0, toolInputTokens: 0, cachedInputTokens: 0, totalTokens: 0, ...extra,
});

describe('resolvePrice', () => {
  it.each([
    ['claude-haiku-5-5', { inputPerMUsd: 0.1, cachedInputPerMUsd: 0.01, cacheWritePerMUsd: 0.125, outputPerMUsd: 0.5 }],
    ['claude-sonnet-5-5', { inputPerMUsd: 2, cachedInputPerMUsd: 0.2, cacheWritePerMUsd: 2.5, outputPerMUsd: 10 }],
    ['gpt-6-luna', { inputPerMUsd: 0.1, cachedInputPerMUsd: 0.01, cacheWritePerMUsd: 0.125, outputPerMUsd: 0.5 }],
    ['gemini-3.5-flash-lite', { inputPerMUsd: 0.3, cachedInputPerMUsd: 0.03, outputPerMUsd: 2.5 }],
  ])('既知のモデル %s', (model, price) => {
    expect(resolvePrice(model, {})).toEqual({ price, source: 'table', tableName: expect.any(String), usdJpy: 150 });
  });

  it('版付きの ID（-日付・@版）にも当たり、別のモデルの接頭辞には当たらない', () => {
    expect(findTablePrice('claude-haiku-5-5-20261001')?.name).toBe('Claude Haiku 5.5');
    expect(findTablePrice('gemini-3.5-flash-lite@001')?.name).toBe('Gemini 3.5 Flash-Lite');
    expect(findTablePrice('gemini-3.5-flash')).toBeNull();
    expect(findTablePrice('claude-haiku-5-50')).toBeNull();
  });

  it('表にあるモデルは LLM_PRICE_* があっても表の単価を使う（為替だけは COST_ESTIMATE_USD_JPY を使う）', () => {
    // 本番の Gemini の単価を export したシェルで Haiku を流した場合
    const r = resolvePrice('claude-haiku-5-5', {
      LLM_PRICE_INPUT_PER_M_USD: '0.3',
      LLM_PRICE_OUTPUT_PER_M_USD: '2.5',
      LLM_PRICE_CACHED_INPUT_PER_M_USD: '0.03',
      LLM_PRICE_CACHE_WRITE_PER_M_USD: '0',
      COST_ESTIMATE_USD_JPY: '140',
    });
    expect(r).toEqual({
      price: { inputPerMUsd: 0.1, cachedInputPerMUsd: 0.01, cacheWritePerMUsd: 0.125, outputPerMUsd: 0.5 },
      source: 'table',
      tableName: 'Claude Haiku 5.5',
      usdJpy: 140,
    });
    // 表にあるモデルでは LLM_PRICE_* を読まないので、不正な値でも throw しない
    expect(resolvePrice('gpt-6-luna', { LLM_PRICE_INPUT_PER_M_USD: 'abc' }).source).toBe('table');
  });

  it('未知のモデルは不明。入力と出力の単価が env にあれば使う（出典 env）', () => {
    expect(resolvePrice('mystery', {})).toEqual({ price: null, source: 'unknown', tableName: null, usdJpy: 150 });
    expect(resolvePrice('mystery', { LLM_PRICE_INPUT_PER_M_USD: '1' }).price).toBeNull();
    expect(resolvePrice('mystery', { LLM_PRICE_INPUT_PER_M_USD: '1', LLM_PRICE_OUTPUT_PER_M_USD: '2' })).toEqual({
      price: { inputPerMUsd: 1, outputPerMUsd: 2 }, source: 'env', tableName: null, usdJpy: 150,
    });
    expect(
      resolvePrice('mystery', {
        LLM_PRICE_INPUT_PER_M_USD: '1', LLM_PRICE_OUTPUT_PER_M_USD: '2',
        LLM_PRICE_CACHED_INPUT_PER_M_USD: '0.1', LLM_PRICE_CACHE_WRITE_PER_M_USD: '1.25',
      }).price,
    ).toEqual({ inputPerMUsd: 1, outputPerMUsd: 2, cachedInputPerMUsd: 0.1, cacheWritePerMUsd: 1.25 });
  });

  it('不正な値は throw、空白は未設定（表に無いモデル）', () => {
    expect(() => resolvePrice('mystery', { LLM_PRICE_INPUT_PER_M_USD: 'abc' })).toThrow(/LLM_PRICE_INPUT_PER_M_USD/);
    expect(() => resolvePrice('mystery', { LLM_PRICE_INPUT_PER_M_USD: '-1' })).toThrow();
    expect(() => resolvePrice('claude-haiku-5-5', { COST_ESTIMATE_USD_JPY: 'x' })).toThrow(/COST_ESTIMATE_USD_JPY/);
    expect(resolvePrice('mystery', { LLM_PRICE_INPUT_PER_M_USD: '  ', LLM_PRICE_OUTPUT_PER_M_USD: '2' }).source).toBe('unknown');
  });
});

describe('estimateCallCostUsd', () => {
  const haiku = resolvePrice('claude-haiku-5-5', {}).price;
  if (!haiku) throw new Error('unreachable');

  it('実測: 非キャッシュ・読み・書き・出力を別の単価で数える', () => {
    const u = usage({ inputTokens: 20_000, cachedInputTokens: 15_000, cacheWriteInputTokens: 3_000, outputTokens: 400 });
    // 2,000 × 0.1 + 15,000 × 0.01 + 3,000 × 0.125 + 400 × 0.5 = 200 + 150 + 375 + 200 = 925
    expect(estimateCallCostUsd(u, haiku, 'measured')).toBeCloseTo(925 / 1e6, 12);
    // キャッシュ無し換算: 20,000 × 0.1 + 400 × 0.5 = 2,200（書き込みの割増は含まない）
    expect(estimateCallCostUsd(u, haiku, 'uncached')).toBeCloseTo(2200 / 1e6, 12);
  });

  it('OpenAI 形（推論を分ける）と Anthropic 形（出力に含む）で、同じ課金額なら同じ費用', () => {
    const openAi = usage({ inputTokens: 10_000, cachedInputTokens: 8_000, outputTokens: 300, reasoningTokens: 700 });
    const anthropic = usage({ inputTokens: 10_000, cachedInputTokens: 8_000, outputTokens: 1_000, reasoningIncludedInOutput: true });
    expect(estimateCallCostUsd(openAi, haiku, 'measured')).toBeCloseTo(estimateCallCostUsd(anthropic, haiku, 'measured'), 12);
    expect(estimateCallCostUsd(openAi, haiku, 'uncached')).toBeCloseTo(estimateCallCostUsd(anthropic, haiku, 'uncached'), 12);
  });

  it('読み・書きの単価が無ければ入力の単価で数え、非キャッシュは 0 で打ち止め', () => {
    const plain = { inputPerMUsd: 1, outputPerMUsd: 2 };
    expect(estimateCallCostUsd(usage({ inputTokens: 100, cachedInputTokens: 60, cacheWriteInputTokens: 60 }), plain, 'measured')).toBeCloseTo(120 / 1e6, 12);
  });
});
