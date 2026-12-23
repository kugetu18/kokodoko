import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import { checkRawOutput, checkSchema } from './schemaCheck';

describe('checkRawOutput', () => {
  it('適合する出力は ok', () => {
    expect(checkRawOutput('{"spotIds":["a"],"needsKnowledge":false,"questionKind":"place"}', STAGE1_SCHEMA)).toEqual({ ok: true, errors: [] });
    expect(checkRawOutput('{"text":"x","spots":[{"id":"a","name":"A"}]}', STAGE2_SCHEMA).ok).toBe(true);
  });

  it.each([
    ['JSON の破損', '{"spotIds":[', STAGE1_SCHEMA, 'JSON として読めません'],
    ['余分なキー', '{"spotIds":[],"needsKnowledge":true,"questionKind":"place","extra":1}', STAGE1_SCHEMA, '$.extra: スキーマに無いキーです'],
    ['欠けたキー', '{"spotIds":[],"questionKind":"place"}', STAGE1_SCHEMA, '$.needsKnowledge: 必須のキーがありません'],
    ['型違い', '{"spotIds":"a","needsKnowledge":"no","questionKind":"place"}', STAGE1_SCHEMA, '$.spotIds: array ではありません'],
    ['入れ子の余分なキー', '{"text":"x","spots":[{"id":"a","name":"A","d":1}]}', STAGE2_SCHEMA, '$.spots[0].d: スキーマに無いキーです'],
    ['配列の要素の型違い', '{"text":"x","spots":["a"]}', STAGE2_SCHEMA, '$.spots[0]: object ではありません'],
  ])('%s は不適合', (_label, text, schema, error) => {
    const result = checkRawOutput(text, schema);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain(error);
  });

  it('number / integer / null の扱い', () => {
    expect(checkSchema(1.5, { type: 'number' })).toEqual([]);
    expect(checkSchema(1.5, { type: 'integer' })).toHaveLength(1);
    expect(checkSchema(null, { type: 'object', properties: {} })).toHaveLength(1);
  });
});
