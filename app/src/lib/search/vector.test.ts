import { describe, expect, it } from 'vitest';
import { clamp01, dot, l2Normalize } from './vector';

describe('l2Normalize', () => {
  it('長さ 1 の Float32Array にする', () => {
    const v = l2Normalize([3, 4]);
    expect(v).toBeInstanceOf(Float32Array);
    expect(Array.from(v ?? [])).toEqual([expect.closeTo(0.6, 6), expect.closeTo(0.8, 6)]);
    expect(dot(v!, v!)).toBeCloseTo(1, 6);
  });

  it('ゼロベクトル・空・有限でない要素を含むものは null', () => {
    expect(l2Normalize([0, 0, 0])).toBeNull();
    expect(l2Normalize([])).toBeNull();
    expect(l2Normalize([1, Number.NaN])).toBeNull();
    expect(l2Normalize([1, Number.POSITIVE_INFINITY])).toBeNull();
  });

  it('元の配列を変えない', () => {
    const src = [1, 1];
    l2Normalize(src);
    expect(src).toEqual([1, 1]);
  });
});

describe('dot', () => {
  it('正規化済みどうしの内積は cosine になる', () => {
    const a = l2Normalize([1, 0])!;
    const b = l2Normalize([1, 1])!;
    expect(dot(a, b)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(dot(a, l2Normalize([-1, 0])!)).toBeCloseTo(-1, 6);
  });

  it('長さが違えば RangeError', () => {
    expect(() => dot([1, 2], [1, 2, 3])).toThrow(RangeError);
  });
});

describe('clamp01', () => {
  it('0〜1 に丸め、NaN は 0', () => {
    expect(clamp01(-0.3)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(1.0000001)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
  });
});
