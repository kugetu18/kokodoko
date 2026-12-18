import { describe, expect, it } from 'vitest';
import {
  badRequest,
  checkLabels,
  checkNullableString,
  checkOptionalString,
  checkPosition,
  declaredBodyExceeds,
  INVALID_POSITION_MESSAGE,
  isValidEntityId,
  MAX_LABEL_CHARS,
  MAX_LABELS,
  MAX_URL_CHARS,
  readJsonObject,
} from './adminInput';

/** 本文（文字列のまま）と見出しから要求を作る。 */
const requestOf = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/x', { method: 'POST', body, headers });

describe('isValidEntityId', () => {
  // 採番の形（<種類>_<英数字>）と、確認の手順が使う実在しない ID は通す
  it.each(['a1', 'spot_m1abc23xyz9', 'A-b_c', 'x'.repeat(64), 'deploy-smoke-nonexistent-anchor'])('%j は true', (id) => {
    expect(isValidEntityId(id)).toBe(true);
  });

  // パスの区切り・先頭の記号・長すぎる値・文字列以外は通さない
  it.each(['', '_global', '-a', 'a/b', '..', 'a.b', 'a b', 'x'.repeat(65), 1, null, undefined, ['a']])(
    '%j は false',
    (id) => {
      expect(isValidEntityId(id)).toBe(false);
    },
  );
});

describe('readJsonObject', () => {
  it('JSON のオブジェクトなら、その値を返す', async () => {
    expect(await readJsonObject(requestOf('{"a":1}'))).toEqual({ a: 1 });
  });

  it.each([
    ['JSON でない', '{oops'],
    ['空', ''],
    ['配列', '[1]'],
    ['null', 'null'],
    ['文字列', '"x"'],
  ])('%s本文は null', async (_label, body) => {
    expect(await readJsonObject(requestOf(body))).toBeNull();
  });
});

describe('badRequest', () => {
  it('400 で { success: false, error } を返す', async () => {
    const res = badRequest('だめ');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'だめ' });
  });
});

describe('checkOptionalString', () => {
  it('キーが無ければ undefined', () => {
    expect(checkOptionalString(undefined, 'name', 3)).toEqual({ ok: true, value: undefined });
  });

  it('trim した値を返す（上限は trim の後で数える）', () => {
    expect(checkOptionalString('  abc  ', 'name', 3)).toEqual({ ok: true, value: 'abc' });
  });

  it('上限ちょうどは通し、1 文字超えは誤り', () => {
    expect(checkOptionalString('あ'.repeat(100), 'name', 100)).toEqual({ ok: true, value: 'あ'.repeat(100) });
    expect(checkOptionalString('あ'.repeat(101), 'name', 100)).toEqual({
      ok: false,
      error: 'name は 100 文字以内にしてください',
    });
  });

  it('上限の数は桁区切りで示す', () => {
    expect(checkOptionalString('x'.repeat(2001), 'description', 2000)).toEqual({
      ok: false,
      error: 'description は 2,000 文字以内にしてください',
    });
  });

  it('url の上限（MAX_URL_CHARS）は 2,000 文字で、2,000 文字は通し 2,001 文字は誤り', () => {
    expect(MAX_URL_CHARS).toBe(2000);
    expect(checkOptionalString('x'.repeat(2000), 'url', MAX_URL_CHARS).ok).toBe(true);
    expect(checkOptionalString('x'.repeat(2001), 'url', MAX_URL_CHARS)).toEqual({
      ok: false,
      error: 'url は 2,000 文字以内にしてください',
    });
  });

  it('上限を指定しなければ長さは見ない', () => {
    expect(checkOptionalString('x'.repeat(10_000), 'url').ok).toBe(true);
  });

  it.each([1, true, null, ['a'], { a: 1 }])('文字列以外（%j）は誤り', (value) => {
    expect(checkOptionalString(value, 'name')).toEqual({ ok: false, error: 'name は文字列で指定してください' });
  });
});

describe('checkNullableString', () => {
  it('null はそのまま返す', () => {
    expect(checkNullableString(null, 'fallbackMessage', 5)).toEqual({ ok: true, value: null });
  });

  it('null 以外は checkOptionalString と同じ', () => {
    expect(checkNullableString(' a ', 'fallbackMessage', 5)).toEqual({ ok: true, value: 'a' });
    expect(checkNullableString(undefined, 'fallbackMessage', 5)).toEqual({ ok: true, value: undefined });
    expect(checkNullableString(1, 'fallbackMessage', 5).ok).toBe(false);
    expect(checkNullableString('x'.repeat(6), 'fallbackMessage', 5).ok).toBe(false);
  });
});

describe('checkLabels', () => {
  it('キーが無ければ undefined', () => {
    expect(checkLabels(undefined)).toEqual({ ok: true, value: undefined });
  });

  it('trim → 空除外 → 重複除去（登場順）した値を返す', () => {
    expect(checkLabels([' 授乳室 ', '授乳室', '', 'トイレ'])).toEqual({ ok: true, value: ['授乳室', 'トイレ'] });
  });

  it.each([['文字列', 'a'], ['null', null], ['数値を含む配列', ['a', 1]], ['null を含む配列', [null]]])(
    '%s は誤り',
    (_label, value) => {
      expect(checkLabels(value)).toEqual({ ok: false, error: 'labels は文字列の配列で指定してください' });
    },
  );

  it('1 個の長さ: 上限ちょうどは通し、1 文字超えは誤り', () => {
    expect(checkLabels(['あ'.repeat(MAX_LABEL_CHARS)]).ok).toBe(true);
    expect(checkLabels(['あ'.repeat(MAX_LABEL_CHARS + 1)])).toEqual({
      ok: false,
      error: 'ラベルは 1 個 30 文字以内にしてください',
    });
  });

  it('個数: 上限ちょうどは通し、1 個超えは誤り（重複は除いた後で数える）', () => {
    const labels = (n: number) => Array.from({ length: n }, (_, i) => `l${i}`);
    expect(checkLabels(labels(MAX_LABELS)).ok).toBe(true);
    expect(checkLabels([...labels(MAX_LABELS), 'l0', ' l1 '])).toEqual({ ok: true, value: labels(MAX_LABELS) });
    expect(checkLabels(labels(MAX_LABELS + 1))).toEqual({ ok: false, error: 'ラベルは 20 個までにしてください' });
  });
});

describe('checkPosition', () => {
  it.each([
    { x: 0, y: 0 },
    { x: 1, y: 1 },
    { x: 0.25, y: 0.75 },
  ])('0〜1 の数値の組（境界を含む）は通す: %j', (position) => {
    expect(checkPosition(position)).toEqual({ ok: true, value: position });
  });

  it('x・y 以外のキーは捨てる', () => {
    expect(checkPosition({ x: 0.5, y: 0.5, z: 9 })).toEqual({ ok: true, value: { x: 0.5, y: 0.5 } });
  });

  it.each([
    ['x が 1 超', { x: 1.01, y: 0.5 }],
    ['y が負', { x: 0.5, y: -0.1 }],
    ['数字の文字列', { x: '0.5', y: 0.5 }],
    ['null（数値にすると 0 になる値）', { x: null, y: 0.5 }],
    ['NaN', { x: Number.NaN, y: 0.5 }],
    ['無限大', { x: Number.POSITIVE_INFINITY, y: 0.5 }],
    ['y が無い', { x: 0.5 }],
    ['null', null],
    ['配列', [0.5, 0.5]],
    ['数値', 0.5],
  ])('%s は誤り', (_label, position) => {
    expect(checkPosition(position)).toEqual({ ok: false, error: INVALID_POSITION_MESSAGE });
  });
});

describe('declaredBodyExceeds', () => {
  it('申告が上限を超えれば true、ちょうどなら false', () => {
    expect(declaredBodyExceeds(requestOf('x', { 'content-length': '101' }), 100)).toBe(true);
    expect(declaredBodyExceeds(requestOf('x', { 'content-length': '100' }), 100)).toBe(false);
  });

  it('申告が無い・数字でないときは false（読み込んだ後の検査に任せる）', () => {
    expect(declaredBodyExceeds(new Request('http://localhost/api/x'), 0)).toBe(false);
    expect(declaredBodyExceeds(requestOf('x', { 'content-length': 'abc' }), 0)).toBe(false);
    expect(declaredBodyExceeds(requestOf('x', { 'content-length': '-5' }), 0)).toBe(false);
  });
});
