import { describe, expect, it } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';

// 検索の絞り込み（buildAreaFilter）のテストは lib/search/vertexFilter.test.ts にある。
describe('GLOBAL_AREA_ID', () => {
  it('全エリア横断ナレッジの予約値は _global（Firestore と索引に保存済みの値なので変えない）', () => {
    expect(GLOBAL_AREA_ID).toBe('_global');
  });
});
