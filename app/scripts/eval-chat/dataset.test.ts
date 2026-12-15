import { describe, expect, it } from 'vitest';
import { computeDistance } from '@/lib/chat/geometry';
import { ANCHORS, SAME_NAME, SPOT_TYPE_COUNTS, generateDataset, scaledTypeCounts } from './dataset';

const dataset = generateDataset(20261001);

describe('generateDataset', () => {
  it('スポット 240 件、アンカー 3 つ（位置は固定）、エリア 1 つ', () => {
    expect(dataset.spots).toHaveLength(240);
    expect(new Set(dataset.spots.map((s) => s.id)).size).toBe(240);
    expect(dataset.anchors.map((a) => [a.label, a.position])).toEqual([
      ['正面ゲート', { x: 0.5, y: 0.95 }],
      ['中央広場', { x: 0.5, y: 0.5 }],
      ['北エリア入口', { x: 0.2, y: 0.1 }],
    ]);
    expect(dataset.area.id).toBe('eval-park');
    const fallback = dataset.spots.find((s) => s.id === dataset.area.fallbackSpotId);
    expect(fallback?.labels[0]).toBe('案内所');
  });

  it('主ラベルの件数が表のとおり', () => {
    for (const [label, count] of SPOT_TYPE_COUNTS) {
      expect([label, dataset.spots.filter((s) => s.labels[0] === label).length]).toEqual([label, count]);
    }
  });

  it('英語名だけのスポットが約 15%（読みの辞書つき）', () => {
    const english = Object.keys(dataset.englishNames);
    expect(english.length / dataset.spots.length).toBeGreaterThanOrEqual(0.13);
    expect(english.length / dataset.spots.length).toBeLessThanOrEqual(0.17);
    for (const id of english) {
      const spot = dataset.spots.find((s) => s.id === id);
      expect(spot?.name).toBe(dataset.englishNames[id].latin);
      expect(dataset.englishNames[id].kana).toMatch(/^[\p{Script=Katakana}ー]+$/u);
    }
  });

  it('同名のトイレが 6 件あり、それ以外の名前は一意', () => {
    expect(dataset.spots.filter((s) => s.name === SAME_NAME)).toHaveLength(6);
    const others = dataset.spots.filter((s) => s.name !== SAME_NAME).map((s) => s.name);
    expect(new Set(others).size).toBe(others.length);
  });

  it('名前に機能語が入るスポットにはそのラベルが付く', () => {
    const words: Array<[string, string]> = [['トイレ', 'トイレ'], ['カフェ', 'カフェ'], ['ショップ', 'ショップ'], ['AED', 'AED'], ['ATM', 'ATM'], ['授乳室', '授乳室'], ['喫煙所', '喫煙所']];
    for (const [word, label] of words) {
      for (const s of dataset.spots.filter((x) => x.name.includes(word))) {
        expect(s.labels).toContain(label);
      }
    }
  });

  it('位置は範囲内で、主ラベル × アンカーごとに丸め後の距離に同値が無い', () => {
    for (const s of dataset.spots) {
      expect(s.position.x).toBeGreaterThanOrEqual(0.02);
      expect(s.position.x).toBeLessThanOrEqual(0.98);
    }
    const labels = new Set(dataset.spots.map((s) => s.labels[0]));
    for (const label of labels) {
      const spots = dataset.spots.filter((s) => s.labels[0] === label);
      for (const anchor of ANCHORS) {
        const d = spots.map((s) => computeDistance(s.position, anchor.position));
        expect([label, anchor.label, new Set(d).size]).toEqual([label, anchor.label, d.length]);
      }
    }
  });

  it('同じシードなら同じデータ（ハッシュ一致）、違うシードなら違うデータ', () => {
    expect(generateDataset(20261001).hash).toBe(dataset.hash);
    expect(generateDataset(1).hash).not.toBe(dataset.hash);
    expect(dataset.properNames).toContain('ムーンライトカフェ');
    expect(dataset.properNames).toContain('正面ゲート');
  });

  it('spotCount を変えると比例配分する', () => {
    const counts = scaledTypeCounts(200);
    expect(counts.reduce((a, [, c]) => a + c, 0)).toBe(200);
    expect(counts.every(([, c]) => c >= 1)).toBe(true);
    expect(generateDataset(5, { spotCount: 200 }).spots).toHaveLength(200);
  });
});
