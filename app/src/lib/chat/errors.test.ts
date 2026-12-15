import { describe, expect, it } from 'vitest';
import { formatError } from './errors';

describe('formatError', () => {
  it('Error は name / message / stack / cause を返す', () => {
    const cause = new Error('inner');
    const err = new Error('boom');
    (err as { cause?: unknown }).cause = cause;
    expect(formatError(err)).toEqual({
      name: 'Error',
      message: 'boom',
      stack: err.stack,
      cause,
    });
  });

  it('Error のサブクラスは name を保つ。cause が無ければ undefined', () => {
    const result = formatError(new TypeError('bad'));
    expect(result.name).toBe('TypeError');
    expect(result.message).toBe('bad');
    expect(result.cause).toBeUndefined();
  });

  it('文字列は raw に入れる', () => {
    expect(formatError('oops')).toEqual({ raw: 'oops' });
  });

  it('その他の値は String() した値を raw に入れる', () => {
    expect(formatError(42)).toEqual({ raw: '42' });
    expect(formatError(null)).toEqual({ raw: 'null' });
    expect(formatError(undefined)).toEqual({ raw: 'undefined' });
    expect(formatError({ a: 1 })).toEqual({ raw: '[object Object]' });
  });
});
