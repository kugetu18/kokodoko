import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatTimeoutError, ChatTimer, __setChatClockForTest, chatClock, raceWithTimeout } from './timing';

afterEach(() => {
  // 本番扱いの env を先に戻してから、時計を戻す
  vi.unstubAllEnvs();
  __setChatClockForTest(null);
  vi.useRealTimers();
});

describe('chatClock', () => {
  it('既定は Date.now、差し替えるとその値、null で戻る', () => {
    const before = Date.now();
    expect(chatClock()).toBeGreaterThanOrEqual(before);
    __setChatClockForTest(() => 42);
    expect(chatClock()).toBe(42);
    __setChatClockForTest(null);
    expect(chatClock()).toBeGreaterThanOrEqual(before);
  });

  it('本番では差し替えられない', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setChatClockForTest(() => 0)).toThrow('本番では使えません');
  });
});

describe('ChatTimer', () => {
  it('段階の所要時間を `${段階}Ms` で、全体を totalMs で出す（既定の時計は chatClock）', async () => {
    let t = 1_000;
    __setChatClockForTest(() => t);
    const timer = new ChatTimer();
    expect(timer.startedAt).toBe(1_000);

    await timer.measure('admission', async () => {
      t += 30;
    });
    timer.record('knowledgeSearch', 7);
    t += 5;
    expect(timer.elapsed()).toBe(35);
    expect(timer.toLogFields()).toEqual({ admissionMs: 30, knowledgeSearchMs: 7, totalMs: 35 });
  });

  it('例外で終わった段階も、そこまでの時間を記録して例外をそのまま投げる', async () => {
    let t = 0;
    const timer = new ChatTimer(() => t);
    const failure = new Error('down');
    await expect(
      timer.measure('stage1', async () => {
        t = 25_000;
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(timer.toLogFields()).toEqual({ stage1Ms: 25_000, totalMs: 25_000 });
  });
});

describe('ChatTimeoutError', () => {
  it('段階と元の例外を持つ', () => {
    const cause = new Error('llm timeout');
    const error = new ChatTimeoutError('stage2', { cause });
    expect(error).toMatchObject({ name: 'ChatTimeoutError', stage: 'stage2', cause });
    expect(error.message).toContain('stage2');
    expect(new ChatTimeoutError('knowledge').cause).toBeUndefined();
  });
});

describe('raceWithTimeout', () => {
  it('時間内に終われば結果（または例外）をそのまま返す', async () => {
    await expect(raceWithTimeout(Promise.resolve('ok'), 1_000, () => new Error('late'))).resolves.toBe('ok');
    const failure = new Error('boom');
    await expect(raceWithTimeout(Promise.reject(failure), 1_000, () => new Error('late'))).rejects.toBe(failure);
  });

  it('時間切れなら onTimeout の例外で reject し、負けた側の後からの reject は未処理にしない', async () => {
    vi.useFakeTimers();
    let rejectLater: ((e: unknown) => void) | undefined;
    const slow = new Promise<string>((_, reject) => {
      rejectLater = reject;
    });
    const promise = raceWithTimeout(slow, 100, () => new ChatTimeoutError('knowledge'));
    const caught = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    expect(await caught).toMatchObject({ stage: 'knowledge' });
    rejectLater?.(new Error('later'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('残りが負でも、すぐに時間切れにする', async () => {
    vi.useFakeTimers();
    const promise = raceWithTimeout(new Promise(() => {}), -5, () => new Error('expired'));
    const caught = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(await caught).toMatchObject({ message: 'expired' });
  });
});
