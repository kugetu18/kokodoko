import { describe, expect, it } from 'vitest';
import type { AnchorPoint, Spot } from '@/lib/types';
import { expectationFor, orderedByDistance } from './groundTruth';
import type { EvalQuestion } from './questions';

const spot = (id: string, labels: string[], x: number, y: number): Spot => ({
  id, areaId: 'a', name: id, labels, description: '', position: { x, y }, createdAt: 1,
});
const anchor: AnchorPoint = { id: 'p', areaId: 'a', label: '入口', position: { x: 0, y: 0 }, createdAt: 1 };
const spots = [
  spot('far', ['トイレ'], 0.9, 0.9),
  spot('near', ['トイレ', '屋内'], 0.1, 0.1),
  spot('mid', ['トイレ'], 0.5, 0.5),
  spot('cafe', ['カフェ', '屋内'], 0.2, 0.2),
];
const data = { spots, anchors: [anchor] };
const q = (extra: Partial<EvalQuestion>): EvalQuestion => ({
  id: 'q', category: 'single', lang: 'ja', anchorId: 'p', text: '?', target: { kind: 'none' }, gated: true, tags: [], ...extra,
});

describe('expectationFor', () => {
  it('ラベルの最寄り順（computeDistance の昇順）', () => {
    const e = expectationFor(q({ target: { kind: 'label', label: 'トイレ' } }), data);
    expect(e.ordered).toEqual(['near', 'mid', 'far']);
    expect(e.expectedHead).toBe('near');
    expect(e.kind).toBe('pins');
  });

  it('アンカーが無ければデータの順', () => {
    expect(orderedByDistance(spots, 'トイレ', undefined)).toEqual(['far', 'near', 'mid']);
  });

  it('名前の指定はそのスポット 1 件', () => {
    const e = expectationFor(q({ category: 'name', anchorId: undefined, target: { kind: 'spot', spotId: 'cafe' } }), data);
    expect(e.ordered).toEqual(['cafe']);
    expect(e.expectedHead).toBe('cafe');
  });

  it('該当なしは空、曖昧は許容集合', () => {
    const none = expectationFor(q({ category: 'none', target: { kind: 'none' } }), data);
    expect(none).toEqual({ kind: 'none', ordered: [], expectedHead: null, acceptable: [] });
    const accept = expectationFor(q({ category: 'ambiguous', target: { kind: 'accept', labels: ['屋内'] } }), data);
    expect(accept.acceptable).toEqual(['near', 'cafe']);
    expect(accept.expectedHead).toBeNull();
  });

  it('ラベルを持つスポットが無ければ先頭は null。存在しない ID・アンカーは throw', () => {
    expect(expectationFor(q({ target: { kind: 'label', label: 'ATM' } }), data).expectedHead).toBeNull();
    expect(() => expectationFor(q({ target: { kind: 'spot', spotId: 'x' } }), data)).toThrow();
    expect(() => expectationFor(q({ anchorId: 'zz', target: { kind: 'none' } }), data)).toThrow();
  });
});
