import { describe, expect, it } from 'vitest';
import { buildPrefixRef, inferPrefixCacheStatus } from './prefixCache';
import type { TokenUsage } from './types';

function usage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    inputTokens: 1000,
    outputTokens: 100,
    reasoningTokens: 0,
    toolInputTokens: 0,
    cachedInputTokens: 0,
    totalTokens: 1100,
    ...overrides,
  };
}

describe('buildPrefixRef', () => {
  const base = ['area:1:v1', 'system', '前置の本文', 'model-a'] as const;

  it('同じ入力なら同じ値で、固定長の短い参照になる', () => {
    const a = buildPrefixRef(...base);
    expect(buildPrefixRef(...base)).toBe(a);
    expect(a).toMatch(/^pfx_[0-9a-f]{32}$/);
  });

  it('prefixKey・systemInstruction・text・model のどれが変わっても別の値になる', () => {
    const ref = buildPrefixRef(...base);
    expect(buildPrefixRef('area:1:v2', base[1], base[2], base[3])).not.toBe(ref);
    expect(buildPrefixRef(base[0], 'other', base[2], base[3])).not.toBe(ref);
    expect(buildPrefixRef(base[0], base[1], '別の本文', base[3])).not.toBe(ref);
    expect(buildPrefixRef(base[0], base[1], base[2], 'model-b')).not.toBe(ref);
  });

  it('systemInstruction なしと空文字は同じ、境界をずらした入力は別の値になる', () => {
    expect(buildPrefixRef('k', undefined, 't', 'm')).toBe(buildPrefixRef('k', '', 't', 'm'));
    expect(buildPrefixRef('k', 'ab', 'c', 'm')).not.toBe(buildPrefixRef('k', 'a', 'bc', 'm'));
  });

  it('前置の内容を含まない', () => {
    expect(buildPrefixRef(...base)).not.toContain('前置');
  });
});

describe('inferPrefixCacheStatus', () => {
  it('読みが 0 より大きければ hit（書きがあっても hit）', () => {
    expect(inferPrefixCacheStatus(usage({ cachedInputTokens: 900 }))).toBe('hit');
    expect(inferPrefixCacheStatus(usage({ cachedInputTokens: 10, cacheWriteInputTokens: 500 }))).toBe('hit');
  });

  it('書きが 0 より大きければ created', () => {
    expect(inferPrefixCacheStatus(usage({ cacheWriteInputTokens: 900 }))).toBe('created');
  });

  it('どちらも 0 または未報告なら failed', () => {
    expect(inferPrefixCacheStatus(usage())).toBe('failed');
    expect(inferPrefixCacheStatus(usage({ cacheWriteInputTokens: 0 }))).toBe('failed');
  });

  it('usage が無ければ failed', () => {
    expect(inferPrefixCacheStatus(null)).toBe('failed');
    expect(inferPrefixCacheStatus(undefined)).toBe('failed');
  });
});
