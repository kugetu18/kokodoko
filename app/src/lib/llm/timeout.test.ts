import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallTimeoutError, callWithTimeout, isTimeoutLike } from './timeout';

afterEach(() => {
  vi.useRealTimers();
});

describe('callWithTimeout', () => {
  it('時間内に返れば結果を返し、signal は中断しない', async () => {
    let received: AbortSignal | undefined;
    const value = await callWithTimeout(async (signal) => {
      received = signal;
      return 'ok';
    }, 1_000);
    expect(value).toBe('ok');
    expect(received?.aborted).toBe(false);
  });

  it('時間切れで signal を中断し、CallTimeoutError を投げる（後から来る reject は未処理にしない）', async () => {
    vi.useFakeTimers();
    let received: AbortSignal | undefined;
    let rejectLater: ((e: unknown) => void) | undefined;
    const promise = callWithTimeout(
      (signal) =>
        new Promise<string>((_, reject) => {
          received = signal;
          rejectLater = reject;
        }),
      500,
    );
    // 時計を進める前に失敗の受け取り口を付けておく（未処理の reject にしない）
    const caught = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    expect(await caught).toMatchObject({ name: 'CallTimeoutError', timeoutMs: 500 });
    expect(received?.aborted).toBe(true);
    // 中断を受けた SDK が後から reject しても、未処理の reject にならない
    rejectLater?.(new Error('aborted later'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('呼び出しの例外はそのまま投げる', async () => {
    const failure = new Error('boom');
    await expect(callWithTimeout(async () => Promise.reject(failure), 1_000)).rejects.toBe(failure);
  });

  it.each([0, -1, Number.NaN])('timeoutMs が %s なら呼び出さずに時間切れ', async (ms) => {
    const call = vi.fn(async () => 'never');
    await expect(callWithTimeout(call, ms)).rejects.toBeInstanceOf(CallTimeoutError);
    expect(call).not.toHaveBeenCalled();
  });
});

describe('isTimeoutLike', () => {
  it.each([
    ['CallTimeoutError', new CallTimeoutError(1), true],
    ['AbortError（fetch の中断）', new DOMException('aborted', 'AbortError'), true],
    ['TimeoutError（AbortSignal.timeout）', new DOMException('timed out', 'TimeoutError'), true],
    ['その他の Error', new Error('x'), false],
    ['name が文字列でない', { name: 1 }, false],
    ['null', null, false],
    ['文字列', 'AbortError', false],
  ])('%s → %s', (_label, value, expected) => {
    expect(isTimeoutLike(value)).toBe(expected);
  });
});
