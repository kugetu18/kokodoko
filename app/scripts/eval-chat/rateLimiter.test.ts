import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rateLimiter';

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

describe('createRateLimiter', () => {
  it('毎分の上限を超える開始は、窓が空くまで待つ', async () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ perMinute: 2, concurrency: 10, ...clock });
    const startedAt: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4].map(() =>
        limiter.run(async () => {
          startedAt.push(clock.now());
        }),
      ),
    );
    expect(startedAt).toEqual([0, 0, 60_000, 60_000, 120_000]);
  });

  it('並列数を超えて同時に走らせない', async () => {
    const limiter = createRateLimiter({ perMinute: 1000, concurrency: 2 });
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        limiter.run(async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 5));
          order.push(i);
          active--;
        }),
      ),
    );
    expect(maxActive).toBe(2);
    expect(order).toHaveLength(6);
  });

  it('タスクの例外は呼び出し側に返し、枠は解放する', async () => {
    const limiter = createRateLimiter({ perMinute: 100, concurrency: 1 });
    await expect(limiter.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(limiter.run(async () => 'ok')).resolves.toBe('ok');
  });

  it('1 未満の設定は throw', () => {
    expect(() => createRateLimiter({ perMinute: 0, concurrency: 1 })).toThrow();
    expect(() => createRateLimiter({ perMinute: 1, concurrency: 0 })).toThrow();
  });
});
