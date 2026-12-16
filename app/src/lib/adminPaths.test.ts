import { describe, expect, it } from 'vitest';
import { AREA_SPOTS_SECTION_ID, areaSpotsPath } from './adminPaths';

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
