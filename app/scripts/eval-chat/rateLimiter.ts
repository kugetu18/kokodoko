// 毎分の開始数（直近 60 秒の窓）と並列度の上限。時計と待ち合わせは注入できる（テスト用）。
export interface RateLimiterOptions {
  perMinute: number;
  concurrency: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  windowMs?: number;
}

export interface RateLimiter {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const perMinute = Math.floor(options.perMinute);
  const concurrency = Math.floor(options.concurrency);
  if (!(perMinute >= 1) || !(concurrency >= 1)) {
    throw new Error('perMinute と concurrency は 1 以上にしてください');
  }
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const windowMs = options.windowMs ?? 60_000;

  const starts: number[] = [];
  let active = 0;
  let releaseWaiter: (() => void) | null = null;
  // 取得は 1 本の列で順に行う（先に来た順に開始する）
  let queue: Promise<void> = Promise.resolve();

  async function acquireInOrder(): Promise<void> {
    for (;;) {
      const t = now();
      while (starts.length > 0 && starts[0] <= t - windowMs) starts.shift();
      if (active < concurrency && starts.length < perMinute) {
        active++;
        starts.push(t);
        return;
      }
      if (active >= concurrency) {
        await new Promise<void>((resolve) => {
          releaseWaiter = resolve;
        });
      } else {
        await sleep(Math.max(0, starts[0] + windowMs - t));
      }
    }
  }

  function release(): void {
    active--;
    const waiter = releaseWaiter;
    releaseWaiter = null;
    waiter?.();
  }

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      const acquired = queue.then(acquireInOrder);
      queue = acquired.catch(() => undefined);
      await acquired;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
