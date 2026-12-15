import { describe, expect, it } from 'vitest';
import type { Spot } from '@/lib/types';

import { aggregateLabelPromotionCandidates } from '@/lib/labelSuggestion';

let seq = 0;
function makeSpot(areaId: string, labels: string[]): Spot {
  seq += 1;
  return {
    id: `spot_${seq}`,
    areaId,
    name: `スポット${seq}`,
    labels,
    description: '',
    position: { x: 0, y: 0 },
    createdAt: 0,
  };
}

// 同一ラベルを count 件のスポット（areaIds を順に割り当て）に付与する。
function spotsWithLabel(label: string, areaIds: string[]): Spot[] {
  return areaIds.map((areaId) => makeSpot(areaId, [label]));
}

describe('aggregateLabelPromotionCandidates', () => {
  it('スポットが空のとき空配列を返す', () => {
    expect(aggregateLabelPromotionCandidates([])).toEqual([]);
  });

  it('カタログに既存のラベルは候補から除外する', () => {
    const spots = spotsWithLabel('トイレ', ['a', 'a', 'a']);
    expect(aggregateLabelPromotionCandidates(spots)).toEqual([]);
  });

  it('minSpotCount の既定は 3（2 件は除外、3 件は採用）', () => {
    const spots = [
      ...spotsWithLabel('自由A', ['a', 'a']),
      ...spotsWithLabel('自由B', ['a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots).map((c) => c.label)).toEqual(['自由B']);
  });

  it('minSpotCount を指定するとその件数以上のラベルを採用する', () => {
    const spots = spotsWithLabel('自由A', ['a', 'a']);
    expect(
      aggregateLabelPromotionCandidates(spots, { minSpotCount: 2 }).map((c) => c.label)
    ).toEqual(['自由A']);
  });

  it('使用スポット数の多い順に並べる', () => {
    const spots = [
      ...spotsWithLabel('少', ['a', 'a', 'a']),
      ...spotsWithLabel('多', ['a', 'a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots).map((c) => c.label)).toEqual(['多', '少']);
  });

  it('件数が同じなら使用エリア数の多い順に並べる', () => {
    const spots = [
      ...spotsWithLabel('一エリア', ['a', 'a', 'a']),
      ...spotsWithLabel('二エリア', ['a', 'b', 'b']),
    ];
    expect(aggregateLabelPromotionCandidates(spots).map((c) => c.label)).toEqual([
      '二エリア',
      '一エリア',
    ]);
  });

  it('件数もエリア数も同じならラベル名の昇順に並べる', () => {
    const spots = [
      ...spotsWithLabel('bbb', ['a', 'a', 'a']),
      ...spotsWithLabel('aaa', ['a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots).map((c) => c.label)).toEqual(['aaa', 'bbb']);
  });

  it('limit の既定は 20 件', () => {
    const spots = Array.from({ length: 25 }, (_, i) =>
      spotsWithLabel(`label${String(i).padStart(2, '0')}`, ['a', 'a', 'a'])
    ).flat();
    expect(aggregateLabelPromotionCandidates(spots)).toHaveLength(20);
  });

  it('limit を指定すると上位 N 件のみ返す', () => {
    const spots = [
      ...spotsWithLabel('x1', ['a', 'a', 'a', 'a']),
      ...spotsWithLabel('x2', ['a', 'a', 'a']),
    ];
    expect(
      aggregateLabelPromotionCandidates(spots, { limit: 1 }).map((c) => c.label)
    ).toEqual(['x1']);
  });

  it('areaIds は使用エリアの重複を除いた集合になる', () => {
    const spots = spotsWithLabel('自由', ['a', 'a', 'b']);
    const [candidate] = aggregateLabelPromotionCandidates(spots);
    expect(candidate.areaIds).toEqual(new Set(['a', 'b']));
  });

  it('spotCount はラベルを持つスポット数になる', () => {
    const spots = spotsWithLabel('自由', ['a', 'b', 'c', 'c']);
    const [candidate] = aggregateLabelPromotionCandidates(spots);
    expect(candidate.spotCount).toBe(4);
  });

  it('1 スポットにカタログ語と自由ラベルが混在してもカタログ語のみ除外する', () => {
    const spots = [
      makeSpot('a', ['トイレ', '自由']),
      makeSpot('a', ['トイレ', '自由']),
      makeSpot('a', ['トイレ', '自由']),
    ];
    expect(aggregateLabelPromotionCandidates(spots).map((c) => c.label)).toEqual(['自由']);
  });
});
