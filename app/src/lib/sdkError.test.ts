import { describe, expect, it } from 'vitest';
import { statusOf } from './sdkError';

describe('statusOf', () => {
  it('数値の status を返す', () => {
    expect(statusOf({ status: 429 })).toBe(429);
    expect(statusOf(Object.assign(new Error('x'), { status: 503 }))).toBe(503);
  });

  it.each([
    ['status が文字列', { status: '429' }],
    ['status が無い', {}],
    ['null', null],
    ['文字列', 'boom'],
    ['数値', 500],
    ['undefined', undefined],
  ])('%s のとき undefined', (_label, value) => {
    expect(statusOf(value)).toBeUndefined();
  });
});
