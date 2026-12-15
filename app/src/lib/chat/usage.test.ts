import { describe, expect, it } from 'vitest';
import type { TokenUsage } from '@/lib/llm/types';
import type { TokenPrices } from './types';
import { estimateCostJpy, summarizeUsage } from './usage';

const usage: TokenUsage = {
  inputTokens: 12_000,
  outputTokens: 300,
  reasoningTokens: 700,
  toolInputTokens: 50,
  cachedInputTokens: 10_000,
  totalTokens: 13_050,
};

const prices: TokenPrices = { inputPerMUsd: 0.3, outputPerMUsd: 2.5, usdJpyRate: 150 };

describe('summarizeUsage', () => {
  it('null なら null', () => {
    expect(summarizeUsage(null)).toBeNull();
  });

  it('ログのキー名（promptTokens 等）に写す', () => {
    expect(summarizeUsage(usage)).toEqual({
      promptTokens: 12_000,
      outputTokens: 300,
      thoughtTokens: 700,
      toolUseTokens: 50,
      cachedTokens: 10_000,
      totalTokens: 13_050,
    });
  });

  it('キーの集合と順序を固定する', () => {
    expect(Object.keys(summarizeUsage(usage) ?? {})).toEqual([
      'promptTokens',
      'outputTokens',
      'thoughtTokens',
      'toolUseTokens',
      'cachedTokens',
      'totalTokens',
    ]);
  });
});

describe('estimateCostJpy', () => {
  it('null なら 0', () => {
    expect(estimateCostJpy(null, prices)).toBe(0);
  });

  it('移行前の式と同じ値（入力 = input + toolInput、出力 = output + reasoning、キャッシュ割引なし）', () => {
    // 入力 12,050 トークン × 0.3 USD/M = 0.003615 USD
    // 出力  1,000 トークン × 2.5 USD/M = 0.0025 USD
    // (0.003615 + 0.0025) × 150 = 0.91725 円
    expect(estimateCostJpy(usage, prices)).toBeCloseTo(0.91725, 10);
    // 移行前の実装と同じ演算順序なので、浮動小数点の値まで一致する
    expect(estimateCostJpy(usage, prices)).toBe(
      (((12_000 + 50) / 1_000_000) * 0.3 + ((300 + 700) / 1_000_000) * 2.5) * 150
    );
  });

  it('トークンが 0 なら 0', () => {
    expect(
      estimateCostJpy(
        {
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          toolInputTokens: 0,
          cachedInputTokens: 0,
          totalTokens: 0,
        },
        prices
      )
    ).toBe(0);
  });
});

describe('summarizeUsage: 任意項目', () => {
  it('cacheWriteInputTokens と reasoningIncludedInOutput があるときだけ末尾にキーを足す', () => {
    const summary = summarizeUsage({
      ...usage,
      cacheWriteInputTokens: 2_000,
      reasoningIncludedInOutput: true,
    });
    expect(Object.keys(summary ?? {})).toEqual([
      'promptTokens',
      'outputTokens',
      'thoughtTokens',
      'toolUseTokens',
      'cachedTokens',
      'totalTokens',
      'cacheWriteTokens',
      'reasoningInOutput',
    ]);
    expect(summary).toMatchObject({ cacheWriteTokens: 2_000, reasoningInOutput: true });
  });

  it('片方だけでも、その分のキーだけが付く（0 や false も値として出す）', () => {
    expect(Object.keys(summarizeUsage({ ...usage, cacheWriteInputTokens: 0 }) ?? {}).slice(6)).toEqual([
      'cacheWriteTokens',
    ]);
    expect(
      Object.keys(summarizeUsage({ ...usage, reasoningIncludedInOutput: false }) ?? {}).slice(6)
    ).toEqual(['reasoningInOutput']);
  });
});

describe('estimateCostJpy: キャッシュ考慮の式', () => {
  const cachePrices: TokenPrices = {
    inputPerMUsd: 3,
    outputPerMUsd: 15,
    cachedInputPerMUsd: 0.3,
    cacheWritePerMUsd: 3.75,
    usdJpyRate: 150,
  };

  it('キャッシュの読み・書きの単価が両方あれば、キャッシュ分を別単価にする', () => {
    // uncached = 12,050 - 10,000 - 1,000 = 1,050 → 1,050 × 3 = 3,150
    // cached 10,000 × 0.3 = 3,000、write 1,000 × 3.75 = 3,750、出力 1,000 × 15 = 15,000
    // 24,900 / 1e6 = 0.0249 USD × 150 = 3.735 円
    const u: TokenUsage = { ...usage, cacheWriteInputTokens: 1_000 };
    expect(estimateCostJpy(u, cachePrices)).toBeCloseTo(3.735, 10);
  });

  it('書き込み量が undefined なら 0 として扱う', () => {
    // uncached = 2,050 → 6,150、cached 3,000、出力 15,000 → 24,150 / 1e6 × 150 = 3.6225 円
    expect(estimateCostJpy(usage, cachePrices)).toBeCloseTo(3.6225, 10);
  });

  it('OpenAI 形と Anthropic 形の usage で、課金されるトークンが同じなら同じ円になる', () => {
    // 課金: 非キャッシュ入力 1,000、キャッシュ読み 8,000、キャッシュ書き 500、出力 1,200（推論込み）
    // OpenAI 形: inputTokens はキャッシュ分を含む総量。出力は本文 800 + 推論 400 を分離して報告
    const openAi: TokenUsage = {
      inputTokens: 9_500,
      outputTokens: 800,
      reasoningTokens: 400,
      toolInputTokens: 0,
      cachedInputTokens: 8_000,
      cacheWriteInputTokens: 500,
      totalTokens: 10_700,
    };
    // Anthropic 形: 推論は outputTokens に含まれ（reasoningTokens は 0）、入力は合算済みの総量
    const anthropic: TokenUsage = {
      inputTokens: 9_500,
      outputTokens: 1_200,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 8_000,
      cacheWriteInputTokens: 500,
      totalTokens: 10_700,
    };
    const jpy = estimateCostJpy(openAi, cachePrices);
    expect(estimateCostJpy(anthropic, cachePrices)).toBeCloseTo(jpy, 10);
    // (1,000×3 + 8,000×0.3 + 500×3.75 + 1,200×15) / 1e6 × 150 = 25,275 / 1e6 × 150
    expect(jpy).toBeCloseTo(3.79125, 10);
  });

  it('非キャッシュ入力が負になるときは 0 で打ち止めにする', () => {
    const u: TokenUsage = {
      inputTokens: 1_000,
      outputTokens: 0,
      reasoningTokens: 0,
      toolInputTokens: 0,
      cachedInputTokens: 900,
      cacheWriteInputTokens: 300,
      totalTokens: 1_000,
    };
    // uncached = max(0, 1,000 - 900 - 300) = 0。cached 900 × 0.3 + write 300 × 3.75 = 1,395 / 1e6 × 150
    expect(estimateCostJpy(u, cachePrices)).toBeCloseTo((1_395 / 1_000_000) * 150, 10);
  });
});

describe('estimateCostJpy: キャッシュ単価が片方だけのとき', () => {
  const legacy = (u: TokenUsage) =>
    (((u.inputTokens + u.toolInputTokens) / 1_000_000) * 0.3 +
      ((u.outputTokens + u.reasoningTokens) / 1_000_000) * 2.5) *
    150;

  it('読みの単価だけなら従来の式（キャッシュ割引なし）', () => {
    const u: TokenUsage = { ...usage, cacheWriteInputTokens: 1_000 };
    expect(estimateCostJpy(u, { ...prices, cachedInputPerMUsd: 0.03 })).toBe(legacy(u));
  });

  it('書きの単価だけなら従来の式', () => {
    const u: TokenUsage = { ...usage, cacheWriteInputTokens: 1_000 };
    expect(estimateCostJpy(u, { ...prices, cacheWritePerMUsd: 0.375 })).toBe(legacy(u));
  });

  it('両方そろうと式が切り替わる', () => {
    const both = { ...prices, cachedInputPerMUsd: 0.03, cacheWritePerMUsd: 0.375 };
    expect(estimateCostJpy(usage, both)).not.toBe(legacy(usage));
    expect(estimateCostJpy(usage, both)).toBeLessThan(legacy(usage));
  });
});
