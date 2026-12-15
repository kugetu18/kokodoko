import { describe, expect, it } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { buildAreaFilter } from './vertexFilter';

describe('buildAreaFilter', () => {
  it('areaId が undefined のとき filter なし（undefined）を返す', () => {
    expect(buildAreaFilter(undefined)).toBeUndefined();
  });

  it('areaId が空文字のとき filter なし（undefined）を返す', () => {
    expect(buildAreaFilter('')).toBeUndefined();
  });

  it('通常の areaId では該当エリアと _global を ANY で組み合わせる', () => {
    expect(buildAreaFilter('area_1')).toBe(`areaId: ANY("area_1","${GLOBAL_AREA_ID}")`);
  });

  it('ダブルクォートをバックスラッシュでエスケープする', () => {
    expect(buildAreaFilter('a"b')).toBe('areaId: ANY("a\\"b","_global")');
  });

  it('バックスラッシュを二重化してエスケープする', () => {
    expect(buildAreaFilter('a\\b')).toBe('areaId: ANY("a\\\\b","_global")');
  });
});
