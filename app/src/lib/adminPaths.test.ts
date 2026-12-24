import { describe, expect, it } from 'vitest';
import { addLabelPath, AREA_SPOTS_SECTION_ID, areaSpotsPath, LABEL_NAME_PARAM, LABELS_PATH } from './adminPaths';

describe('areaSpotsPath', () => {
  it('エリアの編集画面のスポットの節への URL を返す', () => {
    expect(areaSpotsPath('area_1')).toBe('/admin/areas/area_1#spots');
  });

  it('# の後ろは、編集画面の節に付ける id と同じ', () => {
    // 編集画面は AREA_SPOTS_SECTION_ID を id に使う。リンクの行き先と値がずれないことを固定する。
    expect(areaSpotsPath('area_1').split('#')[1]).toBe(AREA_SPOTS_SECTION_ID);
  });

  it('URL で特別な意味を持つ文字は符号化し、パスの区切りや別の # を作らない', () => {
    const path = areaSpotsPath('a/b?c#d');
    expect(path).toBe('/admin/areas/a%2Fb%3Fc%23d#spots');
    expect(path.split('#')).toHaveLength(2);
  });
});

describe('addLabelPath', () => {
  it('定番のラベルの画面への URL に、フォームに入れておく名前を付ける', () => {
    const url = new URL(addLabelPath('夜の写真映え'), 'http://localhost');
    expect(url.pathname).toBe(LABELS_PATH);
    expect(url.searchParams.get(LABEL_NAME_PARAM)).toBe('夜の写真映え');
  });

  it('URL で特別な意味を持つ文字が入った名前も、そのまま受け取れる', () => {
    const name = 'A&B=C #1 +50%';
    const url = new URL(addLabelPath(name), 'http://localhost');
    expect([...url.searchParams]).toEqual([[LABEL_NAME_PARAM, name]]);
    expect(url.hash).toBe('');
  });
});
