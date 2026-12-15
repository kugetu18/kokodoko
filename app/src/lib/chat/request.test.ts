import { describe, expect, it } from 'vitest';
import { MAX_AREA_ID_LENGTH, isValidAreaId, readChatBody } from './request';

describe('isValidAreaId', () => {
  // 生成形式（area_ + 小文字英数字）・テストや評価用のデータ・上限ちょうどは通す
  it.each([
    'area_lx3k9a2b4c5d',
    'a1',
    'A',
    'eval-park',
    'area_main',
    'x'.repeat(MAX_AREA_ID_LENGTH),
  ])('%s は通る', (value) => {
    expect(isValidAreaId(value)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['空文字', ''],
    ['先頭が /', '/X'],
    ['末尾が /', 'X/'],
    ['区切りを含む', 'x/y'],
    ['区切りを 2 つ含む', 'x/y/z'],
    ['.', '.'],
    ['..', '..'],
    ['予約スコープ _global', '_global'],
    ['予約スコープ _all', '_all'],
    ['先頭が _', '__x__'],
    ['先頭が -', '-x'],
    ['上限 + 1 文字', 'x'.repeat(MAX_AREA_ID_LENGTH + 1)],
    ['空白を含む', 'a 1'],
    ['末尾の改行', 'a1\n'],
    ['全角', 'エリア'],
    ['数値', 1],
    ['オブジェクト', { id: 'a1' }],
    ['配列', ['a1']],
    ['true', true],
    ['null', null],
    ['undefined', undefined],
  ])('%s は通らない', (_label, value) => {
    expect(isValidAreaId(value)).toBe(false);
  });
});

describe('readChatBody', () => {
  const req = (payload: string) =>
    new Request('http://localhost/api/chat', { method: 'POST', body: payload });

  it('JSON のオブジェクトならそのまま返す', async () => {
    expect(await readChatBody(req('{"message":"質問","areaId":"a1"}'))).toEqual({
      ok: true,
      body: { message: '質問', areaId: 'a1' },
    });
  });

  it.each(['not json', '', '{"message":'])('JSON として読めない本文（%j）は invalid_json', async (payload) => {
    expect(await readChatBody(req(payload))).toEqual({ ok: false, reason: 'invalid_json' });
  });

  it.each(['null', '[]', '[{"message":"質問"}]', '"質問"', '1', 'true'])(
    'オブジェクトでない本文（%s）は not_object',
    async (payload) => {
      expect(await readChatBody(req(payload))).toEqual({ ok: false, reason: 'not_object' });
    },
  );
});
