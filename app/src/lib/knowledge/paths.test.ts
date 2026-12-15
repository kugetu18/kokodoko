import { describe, expect, it } from 'vitest';
import { buildTextPath, metadataPathOf } from './paths';

describe('knowledge paths', () => {
  it('buildTextPath は knowledge/{areaId}/{docId}.txt を返す', () => {
    expect(buildTextPath('area_1', 'know_1')).toBe('knowledge/area_1/know_1.txt');
  });

  it('metadataPathOf は本文のキーから knowledge-meta/{areaId}/{docId}.jsonl を導く', () => {
    expect(metadataPathOf('knowledge/area_1/know_1.txt')).toBe('knowledge-meta/area_1/know_1.jsonl');
    expect(metadataPathOf(buildTextPath('_global', 'd1'))).toBe('knowledge-meta/_global/d1.jsonl');
  });

  it('metadataPathOf はエリアの階層が無い knowledge/{docId}.txt も同じ規則で変換する', () => {
    expect(metadataPathOf('knowledge/know_1.txt')).toBe('knowledge-meta/know_1.jsonl');
  });

  it('metadataPathOf は先頭の knowledge/ と末尾の .txt だけを置き換える', () => {
    expect(metadataPathOf('knowledge/a/knowledge/x.txt.txt')).toBe('knowledge-meta/a/knowledge/x.txt.jsonl');
  });

  it.each([
    ['どちらにも当たらない', 'other/a.md'],
    ['.txt だけ当たる（配信対象の areas/）', 'areas/a1/x.txt'],
    ['knowledge/ だけ当たる', 'knowledge/a1/x.md'],
    ['knowledge/ の直下が .txt だけ', 'knowledge/.txt'],
    ['先頭以外の knowledge/', 'x/knowledge/a1/x.txt'],
    ['metadata のキー', 'knowledge-meta/a1/x.jsonl'],
  ])('metadataPathOf は規則 /^knowledge\\/.+\\.txt$/ に当たらないキーで null（%s）', (_label, key) => {
    expect(metadataPathOf(key)).toBeNull();
  });
});
