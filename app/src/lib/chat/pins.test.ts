import { describe, expect, it } from 'vitest';
import { filterValidSpotIds, splitFallbackFromSpotIds } from './pins';

const m = (...ids: string[]) => ids.map((id) => ({ id, name: id }));

describe('filterValidSpotIds', () => {
  const valid = new Set(['a', 'b', 'c']);

  it('実在しない ID を除去する', () => {
    expect(filterValidSpotIds(m('a', 'x', 'b'), valid, undefined)).toEqual(['a', 'b']);
  });

  it('重複を除去し、最初の出現位置と AI の出力順を保つ', () => {
    expect(filterValidSpotIds(m('c', 'a', 'c', 'b', 'a'), valid, undefined)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('fallbackSpotId は実在 ID 集合に無くても許容する', () => {
    expect(filterValidSpotIds(m('a', 'info'), valid, 'info')).toEqual(['a', 'info']);
  });

  it('fallbackSpotId が未設定なら、集合外の ID は捨てられる', () => {
    expect(filterValidSpotIds(m('a', 'info'), valid, undefined)).toEqual(['a']);
  });

  it('候補が空なら空配列', () => {
    expect(filterValidSpotIds([], valid, 'info')).toEqual([]);
  });
});

describe('splitFallbackFromSpotIds', () => {
  it('fallbackSpotId を spotIds から分離する（他の順序は保つ）', () => {
    expect(splitFallbackFromSpotIds(['a', 'info', 'b'], 'info')).toEqual({
      spotIds: ['a', 'b'],
      fallbackSpotId: 'info',
    });
  });

  it('fallbackSpotId が含まれなければ spotIds のみ（キー自体を持たない）', () => {
    const r = splitFallbackFromSpotIds(['a', 'b'], 'info');
    expect(r).toEqual({ spotIds: ['a', 'b'] });
    expect('fallbackSpotId' in r).toBe(false);
  });

  it('fallbackSpotId が未設定なら何も分離しない', () => {
    expect(splitFallbackFromSpotIds(['a', 'info'], undefined)).toEqual({
      spotIds: ['a', 'info'],
    });
  });

  it('fallbackSpotId だけのとき spotIds は空になる', () => {
    expect(splitFallbackFromSpotIds(['info'], 'info')).toEqual({
      spotIds: [],
      fallbackSpotId: 'info',
    });
  });
});
