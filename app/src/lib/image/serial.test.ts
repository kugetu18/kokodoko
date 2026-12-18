import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SerialQueueTimeoutError, pendingSerialKeys, runSerially } from './serial';

// 試験の時間を短くするため、上限は小さい値にする
const OPTIONS = { waitTimeoutMs: 1_000, holdLimitMs: 1_000 };

/** 外から終わらせられる処理。 */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

// 時間の上限は偽の時計で進める（本物の時間を待たない）。advance(0) は、待っている処理を先に進めるだけ
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('runSerially', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // 同じキーの処理は、来た順に 1 件ずつ実行する
  it('同じキーは 1 件ずつ、来た順に実行する', async () => {
    const order: string[] = [];
    const first = gate();
    const a = runSerially('k-order', async () => {
      order.push('a start');
      await first.opened;
      order.push('a end');
      return 'a';
    }, OPTIONS);
    const b = runSerially('k-order', async () => {
      order.push('b');
      return 'b';
    }, OPTIONS);
    const c = runSerially('k-order', async () => {
      order.push('c');
      return 'c';
    }, OPTIONS);
    await advance(0);
    expect(order).toEqual(['a start']);
    first.open();
    expect(await Promise.all([a, b, c])).toEqual(['a', 'b', 'c']);
    expect(order).toEqual(['a start', 'a end', 'b', 'c']);
  });

  // 違うキーどうしは待たない
  it('違うキーは並んで実行する', async () => {
    const first = gate();
    const a = runSerially('k-x', () => first.opened, OPTIONS);
    const b = runSerially('k-y', async () => 'b', OPTIONS);
    expect(await b).toBe('b');
    first.open();
    await a;
  });

  // 処理が失敗しても番を渡し、失敗はそのまま呼び出し側に返す
  it('失敗しても次に番を渡す', async () => {
    const a = runSerially('k-fail', async () => {
      throw new Error('boom');
    }, OPTIONS);
    const b = runSerially('k-fail', async () => 'b', OPTIONS);
    await expect(a).rejects.toThrow('boom');
    expect(await b).toBe('b');
  });

  // 待ちが上限を過ぎたら、自分の処理は実行せずに打ち切る。後ろの処理は、前の処理が終わるまで待つ
  it('待ちの上限を過ぎたら打ち切り、順番は崩さない', async () => {
    const order: string[] = [];
    const first = gate();
    const a = runSerially('k-wait', async () => {
      order.push('a start');
      await first.opened;
      order.push('a end');
    }, { waitTimeoutMs: 1_000, holdLimitMs: 5_000 });
    let ranB = false;
    const b = runSerially('k-wait', async () => {
      ranB = true;
    }, { waitTimeoutMs: 30, holdLimitMs: 5_000 });
    const c = runSerially('k-wait', async () => {
      order.push('c');
    }, { waitTimeoutMs: 1_000, holdLimitMs: 5_000 });

    const bOutcome = b.catch((e: unknown) => e);
    await advance(30);
    const error = await bOutcome;
    expect(error).toBeInstanceOf(SerialQueueTimeoutError);
    expect((error as SerialQueueTimeoutError).key).toBe('k-wait');
    expect(ranB).toBe(false);
    // b が打ち切られても、c は a が終わるまで始まらない
    await advance(30);
    expect(order).toEqual(['a start']);
    first.open();
    await Promise.all([a, c]);
    expect(order).toEqual(['a start', 'a end', 'c']);
  });

  // 上限を指定したときは、過ぎたら終わっていなくても次に番を渡す（変換の順番待ちが、止まった変換で詰まらない）
  it('持ち続ける上限を過ぎたら次に番を渡す', async () => {
    const stuck = gate();
    const a = runSerially('k-hold', () => stuck.opened, { waitTimeoutMs: 1_000, holdLimitMs: 30 });
    const b = runSerially('k-hold', async () => 'b', { waitTimeoutMs: 1_000, holdLimitMs: 1_000 });
    await advance(30);
    expect(await b).toBe('b');
    stuck.open();
    await a;
  });

  // 上限を指定しなければ、処理が終わるまで番を渡さない。その間の後続は待ちの打ち切りになって実行されず、
  // 前の処理が終われば、そのあいだ待っていた後続が実行される（処理が重ならないことを優先する使い方）
  it('持ち続ける上限を指定しなければ、終わるまで番を渡さない', async () => {
    const stuck = gate();
    const a = runSerially('k-keep', () => stuck.opened, { waitTimeoutMs: 1_000 });
    let ranB = false;
    const b = runSerially('k-keep', async () => {
      ranB = true;
    }, { waitTimeoutMs: 30 });
    const bOutcome = b.catch((e: unknown) => e);
    await advance(30);
    expect(await bOutcome).toBeInstanceOf(SerialQueueTimeoutError);
    expect(ranB).toBe(false);

    // a が止まっているあいだに並んだ c は、a が終わってから実行される
    let ranC = false;
    const c = runSerially('k-keep', async () => {
      ranC = true;
      return 'c';
    }, { waitTimeoutMs: 1_000 });
    await advance(30);
    expect(ranC).toBe(false);
    stuck.open();
    await a;
    expect(await c).toBe('c');
  });

  // 終わったキーは片付け、待ち行列がたまり続けない
  it('すべて終わったらキーを片付ける', async () => {
    await Promise.all([
      runSerially('k-clean', async () => undefined, OPTIONS),
      runSerially('k-clean', async () => undefined, OPTIONS),
    ]);
    await advance(0);
    expect(pendingSerialKeys()).not.toContain('k-clean');
  });
});
