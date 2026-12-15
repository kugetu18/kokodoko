import { describe, expect, it } from 'vitest';
import type { AnchorPoint, Spot } from '@/lib/types';
import {
  HINT_CENTER_BAND,
  attachLocationHints,
  computeDistance,
  deriveImageRegion,
  deriveLocationHint,
} from './geometry';
import type { HydratedSpotPayload } from './types';

function spot(id: string, name: string, x: number, y: number): Spot {
  return {
    id,
    areaId: 'a1',
    name,
    labels: [],
    description: '',
    position: { x, y },
    createdAt: 0,
  };
}

function anchorPoint(id: string, label: string, x: number, y: number): AnchorPoint {
  return { id, areaId: 'a1', label, position: { x, y }, createdAt: 0 };
}

function payload(s: Spot): HydratedSpotPayload {
  return { id: s.id, name: s.name, labels: s.labels, description: s.description };
}

describe('computeDistance', () => {
  it('ユークリッド距離を返す', () => {
    expect(computeDistance({ x: 0, y: 0 }, { x: 0.3, y: 0.4 })).toBe(0.5);
    expect(computeDistance({ x: 0.2, y: 0.2 }, { x: 0.2, y: 0.2 })).toBe(0);
  });

  it('小数 4 桁に丸める', () => {
    // sqrt(0.1^2 + 0.1^2) = 0.141421356...
    expect(computeDistance({ x: 0, y: 0 }, { x: 0.1, y: 0.1 })).toBe(0.1414);
    // sqrt(2) = 1.41421356... → 1.4142
    expect(computeDistance({ x: 0, y: 0 }, { x: 1, y: 1 })).toBe(1.4142);
    // 0.00005 は 4 桁に丸めて 0.0001（toFixed の挙動を固定）
    expect(computeDistance({ x: 0, y: 0 }, { x: 0.00004, y: 0 })).toBe(0);
    expect(computeDistance({ x: 0, y: 0 }, { x: 0.00006, y: 0 })).toBe(0.0001);
  });

  it('引数の順序によらない', () => {
    const a = { x: 0.1, y: 0.9 };
    const b = { x: 0.7, y: 0.2 };
    expect(computeDistance(a, b)).toBe(computeDistance(b, a));
  });
});

describe('deriveImageRegion', () => {
  it('中立帯の幅は 0.15', () => {
    expect(HINT_CENTER_BAND).toBe(0.15);
  });

  it('中央付近（x, y とも 0.35〜0.65 の閉区間）', () => {
    expect(deriveImageRegion({ x: 0.5, y: 0.5 })).toBe('マップ中央付近');
    expect(deriveImageRegion({ x: 0.35, y: 0.35 })).toBe('マップ中央付近');
    expect(deriveImageRegion({ x: 0.65, y: 0.65 })).toBe('マップ中央付近');
  });

  it('境界の外側は上側 / 下側 / 左側 / 右側', () => {
    expect(deriveImageRegion({ x: 0.5, y: 0.349 })).toBe('マップ上側');
    expect(deriveImageRegion({ x: 0.5, y: 0.651 })).toBe('マップ下側');
    expect(deriveImageRegion({ x: 0.349, y: 0.5 })).toBe('マップ左側');
    expect(deriveImageRegion({ x: 0.651, y: 0.5 })).toBe('マップ右側');
  });

  it('縦横の組み合わせは「・」で連結する（縦が先）', () => {
    expect(deriveImageRegion({ x: 0.1, y: 0.1 })).toBe('マップ上側・マップ左側');
    expect(deriveImageRegion({ x: 0.9, y: 0.1 })).toBe('マップ上側・マップ右側');
    expect(deriveImageRegion({ x: 0.1, y: 0.9 })).toBe('マップ下側・マップ左側');
    expect(deriveImageRegion({ x: 0.9, y: 0.9 })).toBe('マップ下側・マップ右側');
  });

  it('端の座標', () => {
    expect(deriveImageRegion({ x: 0, y: 0 })).toBe('マップ上側・マップ左側');
    expect(deriveImageRegion({ x: 1, y: 1 })).toBe('マップ下側・マップ右側');
  });
});

describe('deriveLocationHint', () => {
  it('アンカーが 0 件なら領域語', () => {
    expect(deriveLocationHint({ x: 0.1, y: 0.9 }, [])).toBe('マップ下側・マップ左側');
  });

  it('最寄りアンカーのラベル + 「の近く」', () => {
    const anchors = [
      anchorPoint('n1', '北門', 0.5, 0.05),
      anchorPoint('s1', '南門', 0.5, 0.95),
    ];
    expect(deriveLocationHint({ x: 0.5, y: 0.8 }, anchors)).toBe('南門の近く');
    expect(deriveLocationHint({ x: 0.5, y: 0.2 }, anchors)).toBe('北門の近く');
  });

  it('距離が同じなら先に渡されたアンカーを選ぶ', () => {
    const anchors = [anchorPoint('a', 'A', 0.4, 0.5), anchorPoint('b', 'B', 0.6, 0.5)];
    expect(deriveLocationHint({ x: 0.5, y: 0.5 }, anchors)).toBe('Aの近く');
  });
});

describe('attachLocationHints', () => {
  const anchors = [
    anchorPoint('n', '北門', 0.5, 0.1),
    anchorPoint('s', '南門', 0.5, 0.9),
  ];

  it('同名が 1 件だけならヒントを付けない', () => {
    const spots = [spot('t1', 'トイレ', 0.5, 0.2), spot('c1', 'カフェ', 0.5, 0.8)];
    const result = attachLocationHints(spots.map(payload), new Map(spots.map((s) => [s.id, s])), anchors);
    expect(result).toEqual(spots.map(payload));
    expect(result.every((p) => !('locationHint' in p))).toBe(true);
  });

  it('同名で最寄りアンカーが異なれば、各自の最寄りアンカー名を付ける', () => {
    const spots = [spot('t1', 'トイレ', 0.5, 0.2), spot('t2', 'トイレ', 0.5, 0.8)];
    const result = attachLocationHints(spots.map(payload), new Map(spots.map((s) => [s.id, s])), anchors);
    expect(result.map((p) => p.locationHint)).toEqual(['北門の近く', '南門の近く']);
  });

  it('同名で最寄りアンカーも同じなら、領域語を括弧で足して分離する', () => {
    // どちらも北門が最寄り。領域語は上側・左側 / 上側・右側 で異なる。
    const spots = [spot('t1', 'トイレ', 0.1, 0.1), spot('t2', 'トイレ', 0.9, 0.1)];
    const result = attachLocationHints(
      spots.map(payload),
      new Map(spots.map((s) => [s.id, s])),
      [anchorPoint('n', '北門', 0.5, 0.1)]
    );
    expect(result.map((p) => p.locationHint)).toEqual([
      '北門の近く(マップ上側・マップ左側)',
      '北門の近く(マップ上側・マップ右側)',
    ]);
  });

  it('領域語まで同じなら suffix を付けず一次ヒントのままにする', () => {
    const spots = [spot('t1', 'トイレ', 0.1, 0.1), spot('t2', 'トイレ', 0.2, 0.2)];
    const result = attachLocationHints(
      spots.map(payload),
      new Map(spots.map((s) => [s.id, s])),
      [anchorPoint('n', '北門', 0.5, 0.1)]
    );
    expect(result.map((p) => p.locationHint)).toEqual(['北門の近く', '北門の近く']);
  });

  it('アンカーが 0 件の同名スポットは領域語を一次ヒントにする', () => {
    const spots = [spot('t1', 'トイレ', 0.1, 0.1), spot('t2', 'トイレ', 0.9, 0.9)];
    const result = attachLocationHints(spots.map(payload), new Map(spots.map((s) => [s.id, s])), []);
    expect(result.map((p) => p.locationHint)).toEqual([
      'マップ上側・マップ左側',
      'マップ下側・マップ右側',
    ]);
  });

  it('同名でも spotById に無い id にはヒントを付けない', () => {
    const spots = [spot('t1', 'トイレ', 0.5, 0.2), spot('t2', 'トイレ', 0.5, 0.8)];
    const result = attachLocationHints(
      spots.map(payload),
      new Map([[spots[0].id, spots[0]]]),
      anchors
    );
    expect(result[0].locationHint).toBe('北門の近く');
    expect('locationHint' in result[1]).toBe(false);
  });

  it('入力の payload を変更せず、順序を保つ', () => {
    const spots = [spot('t1', 'トイレ', 0.5, 0.2), spot('t2', 'トイレ', 0.5, 0.8)];
    const input = spots.map(payload);
    const result = attachLocationHints(input, new Map(spots.map((s) => [s.id, s])), anchors);
    expect(result.map((p) => p.id)).toEqual(['t1', 't2']);
    expect(input.every((p) => !('locationHint' in p))).toBe(true);
  });
});
