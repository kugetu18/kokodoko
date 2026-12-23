import { describe, expect, it } from 'vitest';
import { formatError } from './errors';

function withCause(error: Error, cause: unknown): Error {
  (error as { cause?: unknown }).cause = cause;
  return error;
}

describe('formatError', () => {
  it('Error は name / message / stack / cause を返し、cause の Error も同じ形にする', () => {
    const cause = new TypeError('inner');
    const err = withCause(new Error('boom'), cause);
    expect(formatError(err)).toEqual({
      name: 'Error',
      message: 'boom',
      stack: err.stack,
      cause: { name: 'TypeError', message: 'inner', stack: cause.stack, cause: undefined },
    });
  });

  it('入れ子の cause も、JSON にして中身が残る', () => {
    const err = withCause(new Error('outer'), withCause(new Error('middle'), new Error('root')));
    const logged = JSON.parse(JSON.stringify(formatError(err)));
    expect(logged).toMatchObject({ message: 'outer', cause: { message: 'middle', cause: { message: 'root' } } });
    expect(logged.cause.cause.stack).toContain('root');
  });

  it.each([
    ['文字列', 'plain reason'],
    ['オブジェクト', { code: 7 }],
    ['null', null],
  ])('Error でない cause（%s）は、そのまま持つ', (_label, cause) => {
    expect(formatError(withCause(new Error('boom'), cause)).cause).toBe(cause);
  });

  it('自分自身が cause なら、文字列にして止める', () => {
    const err = new Error('self');
    expect(formatError(withCause(err, err)).cause).toBe('Error: self');
  });

  it('cause が循環していたら、戻った所を文字列にして止める', () => {
    const first = new Error('first');
    const second = withCause(new Error('second'), first);
    const result = formatError(withCause(first, second));
    expect(result).toMatchObject({ message: 'first', cause: { message: 'second', cause: 'Error: first' } });
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it('cause は 5 段まで整形し、その先は文字列にする', () => {
    let err = new Error('e7');
    for (let i = 6; i >= 0; i--) err = withCause(new Error(`e${i}`), err);
    let node = formatError(err);
    for (let depth = 1; depth <= 5; depth++) {
      node = node.cause as Record<string, unknown>;
      expect(node.message).toBe(`e${depth}`);
    }
    expect(node.cause).toBe('Error: e6');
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
