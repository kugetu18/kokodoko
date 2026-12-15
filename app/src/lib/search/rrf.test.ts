import { describe, expect, it } from 'vitest';
import { DEFAULT_RRF_K, reciprocalRankFusion } from './rrf';

describe('reciprocalRankFusion', () => {
  it('各リストの順位 r について 1/(k + r) を足す', () => {
    const fused = reciprocalRankFusion([[{ docId: 'a' }, { docId: 'b' }], [{ docId: 'b' }, { docId: 'a' }]]);
    expect(DEFAULT_RRF_K).toBe(60);
    const a = fused.find((f) => f.docId === 'a');
    expect(a?.rrf).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(a?.ranks).toEqual([1, 2]);
  });

  it('片方のリストにしか無い文書も候補に含め、無い側の順位は undefined', () => {
    const fused = reciprocalRankFusion([[{ docId: 'bm25-only' }], [{ docId: 'vec-only', score: 0.8 }]]);
    expect(fused.map((f) => f.docId).sort()).toEqual(['bm25-only', 'vec-only']);
    expect(fused.find((f) => f.docId === 'bm25-only')?.ranks).toEqual([1, undefined]);
    expect(fused.find((f) => f.docId === 'vec-only')?.ranks).toEqual([undefined, 1]);
  });

  it('両方で上位の文書が先に来る', () => {
    const fused = reciprocalRankFusion([
      [{ docId: 'x' }, { docId: 'both' }],
      [{ docId: 'both' }, { docId: 'y' }],
    ]);
    expect(fused[0].docId).toBe('both');
  });

  it('同点は score（cosine）の降順。score の無い文書は後ろ', () => {
    const fused = reciprocalRankFusion([
      [{ docId: 'none' }, { docId: 'low', score: 0.2 }],
      [{ docId: 'high', score: 0.9 }],
    ]);
    // none と high は同じ rrf（1/61）。high は score を持つので先。
    expect(fused.map((f) => f.docId)).toEqual(['high', 'none', 'low']);
  });

  it('同点で score も同じなら docId の昇順', () => {
    const fused = reciprocalRankFusion([[{ docId: 'b', score: 0.5 }], [{ docId: 'a', score: 0.5 }]]);
    expect(fused.map((f) => f.docId)).toEqual(['a', 'b']);
    const noScore = reciprocalRankFusion([[{ docId: 'd' }], [{ docId: 'c' }]]);
    expect(noScore.map((f) => f.docId)).toEqual(['c', 'd']);
  });

  it('score は複数のリストのうち最大値を使う', () => {
    const fused = reciprocalRankFusion([[{ docId: 'a', score: 0.3 }], [{ docId: 'a', score: 0.7 }]]);
    expect(fused[0].score).toBe(0.7);
  });

  it('k が小さいほど上位の差が大きく効く', () => {
    // a: 1 位と 3 位、b: 2 位と 2 位。k=60 では a が上、k=1 でも a が上だが差が広がる。
    const lists = [
      [{ docId: 'a' }, { docId: 'b' }, { docId: 'c' }],
      [{ docId: 'c' }, { docId: 'b' }, { docId: 'a' }],
    ];
    const at = (k: number) => {
      const fused = reciprocalRankFusion(lists, k);
      const v = (id: string) => fused.find((f) => f.docId === id)?.rrf ?? 0;
      return v('a') - v('b');
    };
    expect(at(1)).toBeCloseTo(1 / 2 + 1 / 4 - 2 / 3, 12);
    expect(at(60)).toBeCloseTo(1 / 61 + 1 / 63 - 2 / 62, 12);
    expect(at(1)).toBeGreaterThan(at(60));
  });

  it('同じリストに同じ docId が複数あれば最初の 1 件だけを数える', () => {
    const fused = reciprocalRankFusion([[{ docId: 'a' }, { docId: 'a' }, { docId: 'b' }]]);
    expect(fused.find((f) => f.docId === 'b')?.ranks).toEqual([2]);
    expect(fused.find((f) => f.docId === 'a')?.rrf).toBeCloseTo(1 / 61, 12);
  });

  it('空のリストなら空', () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
    expect(reciprocalRankFusion([])).toEqual([]);
  });
});
