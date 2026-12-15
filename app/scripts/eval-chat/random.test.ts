import { describe, expect, it } from 'vitest';
import { createRng, sha256OfJson } from './random';

describe('createRng', () => {
  it('同じシードなら同じ列、違うシードなら違う列', () => {
    const seq = (seed: number) => {
      const rng = createRng(seed);
      return Array.from({ length: 5 }, () => rng.next());
    };
    expect(seq(42)).toEqual(seq(42));
    expect(seq(42)).not.toEqual(seq(43));
    for (const v of seq(7)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('int は範囲内、shuffle は元の配列を変えずに同じ要素を並べ替える', () => {
    const rng = createRng(1);
    for (let i = 0; i < 100; i++) {
      const v = rng.int(3, 5);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(5);
    }
    const items = [1, 2, 3, 4, 5, 6];
    const shuffled = createRng(9).shuffle(items);
    expect(items).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...shuffled].sort()).toEqual(items);
    expect(createRng(9).shuffle(items)).toEqual(shuffled);
    expect(() => rng.pick([])).toThrow();
  });
});

describe('sha256OfJson', () => {
  it('同じ値なら同じハッシュ', () => {
    expect(sha256OfJson({ a: 1 })).toBe(sha256OfJson({ a: 1 }));
    expect(sha256OfJson({ a: 1 })).not.toBe(sha256OfJson({ a: 2 }));
    expect(sha256OfJson([])).toMatch(/^[0-9a-f]{64}$/);
  });
});
