import { describe, expect, it, vi } from 'vitest';
import { mergeLabelCatalog } from '@/lib/labelCatalog';
import type { Spot } from '@/lib/types';

import {
  aggregateLabelPromotionCandidates,
  fetchLabelPromotionCandidates,
  loadLabelPromotionCandidates,
} from '@/lib/labelSuggestion';

// 保存先の、スポットと、足した定番のラベルの読み取りだけを偽物にする
const { listSpots, getLabelCatalog } = vi.hoisted(() => ({
  listSpots: vi.fn<() => Promise<Spot[]>>(),
  getLabelCatalog: vi.fn<() => Promise<{ items?: unknown } | null>>(),
}));
vi.mock('@/lib/data', () => ({
  getRepositories: () => ({ spots: { list: listSpots }, labelCatalog: { get: getLabelCatalog } }),
}));

// コードに書いた定番の一覧（足した分は 0 個）
const { catalog } = mergeLabelCatalog([]);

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
    expect(aggregateLabelPromotionCandidates([], catalog)).toEqual([]);
  });

  it('カタログに既存のラベルは候補から除外する', () => {
    const spots = spotsWithLabel('トイレ', ['a', 'a', 'a']);
    expect(aggregateLabelPromotionCandidates(spots, catalog)).toEqual([]);
  });

  it('minSpotCount の既定は 3（2 件は除外、3 件は採用）', () => {
    const spots = [
      ...spotsWithLabel('自由A', ['a', 'a']),
      ...spotsWithLabel('自由B', ['a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog).map((c) => c.label)).toEqual(['自由B']);
  });

  it('minSpotCount を指定するとその件数以上のラベルを採用する', () => {
    const spots = spotsWithLabel('自由A', ['a', 'a']);
    expect(
      aggregateLabelPromotionCandidates(spots, catalog, { minSpotCount: 2 }).map((c) => c.label)
    ).toEqual(['自由A']);
  });

  it('使用スポット数の多い順に並べる', () => {
    const spots = [
      ...spotsWithLabel('少', ['a', 'a', 'a']),
      ...spotsWithLabel('多', ['a', 'a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog).map((c) => c.label)).toEqual(['多', '少']);
  });

  it('件数が同じなら使用エリア数の多い順に並べる', () => {
    const spots = [
      ...spotsWithLabel('一エリア', ['a', 'a', 'a']),
      ...spotsWithLabel('二エリア', ['a', 'b', 'b']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog).map((c) => c.label)).toEqual([
      '二エリア',
      '一エリア',
    ]);
  });

  it('件数もエリア数も同じならラベル名の昇順に並べる', () => {
    const spots = [
      ...spotsWithLabel('bbb', ['a', 'a', 'a']),
      ...spotsWithLabel('aaa', ['a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog).map((c) => c.label)).toEqual(['aaa', 'bbb']);
  });

  it('limit の既定は 20 件', () => {
    const spots = Array.from({ length: 25 }, (_, i) =>
      spotsWithLabel(`label${String(i).padStart(2, '0')}`, ['a', 'a', 'a'])
    ).flat();
    expect(aggregateLabelPromotionCandidates(spots, catalog)).toHaveLength(20);
  });

  it('limit を指定すると上位 N 件のみ返す', () => {
    const spots = [
      ...spotsWithLabel('x1', ['a', 'a', 'a', 'a']),
      ...spotsWithLabel('x2', ['a', 'a', 'a']),
    ];
    expect(
      aggregateLabelPromotionCandidates(spots, catalog, { limit: 1 }).map((c) => c.label)
    ).toEqual(['x1']);
  });

  it('areaIds は使用エリアの重複を除いた集合になる', () => {
    const spots = spotsWithLabel('自由', ['a', 'a', 'b']);
    const [candidate] = aggregateLabelPromotionCandidates(spots, catalog);
    expect(candidate.areaIds).toEqual(new Set(['a', 'b']));
  });

  it('spotCount はラベルを持つスポット数になる', () => {
    const spots = spotsWithLabel('自由', ['a', 'b', 'c', 'c']);
    const [candidate] = aggregateLabelPromotionCandidates(spots, catalog);
    expect(candidate.spotCount).toBe(4);
  });

  it('1 スポットにカタログ語と自由ラベルが混在してもカタログ語のみ除外する', () => {
    const spots = [
      makeSpot('a', ['トイレ', '自由']),
      makeSpot('a', ['トイレ', '自由']),
      makeSpot('a', ['トイレ', '自由']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog).map((c) => c.label)).toEqual(['自由']);
  });
});

// 全角と半角、大文字と小文字だけが違う語の扱い
describe('aggregateLabelPromotionCandidates（書き方だけが違う語）', () => {
  it('定番と書き方だけが違うラベルは、候補から除外する', () => {
    const spots = [
      ...spotsWithLabel('ＡＴＭ', ['a', 'a', 'a']),
      ...spotsWithLabel('atm', ['a', 'a', 'a']),
    ];
    expect(aggregateLabelPromotionCandidates(spots, catalog)).toEqual([]);
  });

  it('自由ラベルどうしをまとめて数え、いちばん多い書き方で出す', () => {
    // どの書き方も単独では 3 か所に届かないが、合わせると届く
    const spots = [
      ...spotsWithLabel('VR', ['a']),
      ...spotsWithLabel('ＶＲ', ['b', 'b']),
      ...spotsWithLabel('vr', ['c']),
    ];
    const candidates = aggregateLabelPromotionCandidates(spots, catalog);
    expect(candidates).toEqual([{ label: 'ＶＲ', spotCount: 4, areaIds: new Set(['a', 'b', 'c']) }]);
  });

  it('書き方の数が同じなら、読んだ順によらず、文字コードの小さい書き方で出す', () => {
    const spots = [...spotsWithLabel('ＶＲ', ['a', 'a']), ...spotsWithLabel('VR', ['a', 'a'])];
    for (const ordered of [spots, [...spots].reverse()]) {
      expect(aggregateLabelPromotionCandidates(ordered, catalog).map((c) => c.label)).toEqual(['VR']);
    }
  });

  it('1 つのスポットに 2 つの書き方が付いていても、1 か所と数える', () => {
    const spots = [makeSpot('a', ['VR', 'ＶＲ']), makeSpot('b', ['VR', 'ＶＲ'])];
    expect(aggregateLabelPromotionCandidates(spots, catalog)).toEqual([]);
    expect(aggregateLabelPromotionCandidates(spots, catalog, { minSpotCount: 2 })).toEqual([
      { label: 'VR', spotCount: 2, areaIds: new Set(['a', 'b']) },
    ]);
  });

  it('渡した定番の一覧に足した語は、書き方が違っても候補から除外する', () => {
    const added = mergeLabelCatalog([{ id: 'l1', value: 'VR', layer: 'equipment', createdAt: 0 }]);
    const spots = spotsWithLabel('ｖｒ', ['a', 'a', 'a']);
    expect(aggregateLabelPromotionCandidates(spots, added.catalog)).toEqual([]);
  });
});

describe('fetchLabelPromotionCandidates', () => {
  it('保存先のスポットを、渡した定番の一覧と指定した条件で集計する', async () => {
    listSpots.mockResolvedValue(spotsWithLabel('自由', ['a', 'b']).concat(spotsWithLabel('トイレ', ['a', 'b'])));
    await expect(fetchLabelPromotionCandidates(catalog, { minSpotCount: 2 })).resolves.toEqual([
      { label: '自由', spotCount: 2, areaIds: new Set(['a', 'b']) },
    ]);
  });
});

// 運用モニタリングの画面が呼ぶ入口
describe('loadLabelPromotionCandidates', () => {
  // 「VR」（足した語になる）と「自由」が、それぞれ 3 か所に付いている
  const spots = [...spotsWithLabel('ＶＲ', ['a', 'a', 'a']), ...spotsWithLabel('自由', ['a', 'a', 'a'])];

  it('足した語は、書き方が違っても候補から外れる', async () => {
    listSpots.mockResolvedValue(spots);
    // 何も足していなければ、どちらも候補に出る
    getLabelCatalog.mockResolvedValue(null);
    expect((await loadLabelPromotionCandidates()).map((c) => c.label).sort()).toEqual(['自由', 'ＶＲ'].sort());

    getLabelCatalog.mockResolvedValue({ items: [{ id: 'l1', value: 'vr', layer: 'equipment', createdAt: 0 }] });
    expect((await loadLabelPromotionCandidates()).map((c) => c.label)).toEqual(['自由']);
  });

  it('足した分だけが読めないときも、候補を返さずに失敗する', async () => {
    listSpots.mockResolvedValue(spots);
    getLabelCatalog.mockRejectedValue(new Error('catalog down'));
    await expect(loadLabelPromotionCandidates()).rejects.toThrow('catalog down');

    // 保存されている一覧が配列でないときも、0 個とはみなさない
    getLabelCatalog.mockResolvedValue({ items: 'broken' });
    await expect(loadLabelPromotionCandidates()).rejects.toThrow('items_not_array');
  });

  it('スポットだけが読めないときも失敗する', async () => {
    getLabelCatalog.mockResolvedValue(null);
    listSpots.mockRejectedValue(new Error('spots down'));
    await expect(loadLabelPromotionCandidates()).rejects.toThrow('spots down');
  });
});
