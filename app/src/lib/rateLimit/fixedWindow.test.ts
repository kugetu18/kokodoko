import { describe, expect, it } from 'vitest';
import { MINUTE_WINDOW_MS, createFixedWindowLimiter } from './fixedWindow';

// 時計を手で進められる、1 分の窓の制限器を作る
function setup(options: { limit: number; maxKeys?: number }) {
  let current = 1_000_000;
  const limiter = createFixedWindowLimiter({
    windowMs: MINUTE_WINDOW_MS,
    maxKeys: 100,
    ...options,
    now: () => current,
  });
  return {
    limiter,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

// 同じ鍵で n 回呼び、結果をすべて返す
const checkTimes = (limiter: { check(key: string): unknown }, key: string, n: number) =>
  Array.from({ length: n }, () => limiter.check(key));

// 窓の中での数え方（上限・Retry-After・窓の始め直し）
describe('createFixedWindowLimiter: 窓', () => {
  it('上限ちょうどまでは許可し、次で拒否する（retryAfterSec は窓の終わりまで）', () => {
    const { limiter, advance } = setup({ limit: 3 });
    expect(checkTimes(limiter, 'k', 3)).toEqual([{ allowed: true }, { allowed: true }, { allowed: true }]);
    advance(10_500);
    expect(limiter.check('k')).toEqual({ allowed: false, retryAfterSec: 50 });
  });

  it('1 分に 5 回まで通り、6 回目は拒否する', () => {
    const { limiter } = setup({ limit: 5 });
    const results = checkTimes(limiter, 'k', 6);
    expect(results.slice(0, 5).every((r) => (r as { allowed: boolean }).allowed)).toBe(true);
    expect(results[5]).toEqual({ allowed: false, retryAfterSec: 60 });
  });

  it('窓の終わりの直前は拒否、ちょうど 60 秒で戻る', () => {
    const { limiter, advance } = setup({ limit: 1 });
    expect(limiter.check('k')).toEqual({ allowed: true });
    advance(MINUTE_WINDOW_MS - 1);
    // 残り 1 ミリ秒でも 0 秒とは返さない（最小 1 秒）
    expect(limiter.check('k')).toEqual({ allowed: false, retryAfterSec: 1 });
    advance(1);
    expect(limiter.check('k')).toEqual({ allowed: true });
  });

  it('拒否した要求は数えない（連打しても窓の終わりは延びない）', () => {
    const { limiter, advance } = setup({ limit: 2 });
    checkTimes(limiter, 'k', 2);
    for (let i = 0; i < 5; i += 1) {
      advance(10_000);
      expect(limiter.check('k')).toMatchObject({ allowed: false });
    }
    // 最初の許可から 60 秒で戻り、拒否の 5 回は新しい窓の回数に入っていない
    advance(10_000);
    expect(checkTimes(limiter, 'k', 3)).toEqual([
      { allowed: true },
      { allowed: true },
      { allowed: false, retryAfterSec: 60 },
    ]);
  });

  it('鍵ごとに別々に数える', () => {
    const { limiter } = setup({ limit: 1 });
    expect(limiter.check('a')).toEqual({ allowed: true });
    expect(limiter.check('b')).toEqual({ allowed: true });
    expect(limiter.check('a')).toMatchObject({ allowed: false });
  });
});

// 上限 0 の扱い
describe('createFixedWindowLimiter: 0 は制限しない', () => {
  it('limit が 0 なら常に許可し、状態を持たない', () => {
    const { limiter } = setup({ limit: 0, maxKeys: 1 });
    for (const key of ['a', 'b', 'c']) {
      expect(checkTimes(limiter, key, 50).every((r) => (r as { allowed: boolean }).allowed)).toBe(true);
    }
    expect(limiter.size()).toBe(0);
  });
});

// 期限切れの掃除と、満杯のときの追い出し
describe('createFixedWindowLimiter: 掃除と追い出し', () => {
  it('新しい窓を始めるとき、窓の長さ（1 分）を過ぎた項目を消す', () => {
    const { limiter, advance } = setup({ limit: 1 });
    limiter.check('old1');
    limiter.check('old2');
    advance(MINUTE_WINDOW_MS - 1000);
    limiter.check('recent');
    advance(1000);
    // old1・old2 は 1 分を過ぎたので消え、recent は残る
    limiter.check('new');
    expect(limiter.size()).toBe(2);
    expect(limiter.check('recent')).toMatchObject({ allowed: false });
  });

  it('窓を始め直した鍵は末尾に移り、窓の過ぎた古い鍵だけが掃除される', () => {
    const { limiter, advance } = setup({ limit: 1 });
    limiter.check('a');
    advance(1000);
    limiter.check('b');
    // a の窓が過ぎてから a を使うと、a は窓を始め直して末尾に移る
    advance(MINUTE_WINDOW_MS);
    expect(limiter.check('a')).toEqual({ allowed: true });
    // 新しい鍵 c を入れると、窓の過ぎた b だけが消え、始め直した a は残る
    expect(limiter.check('c')).toEqual({ allowed: true });
    expect(limiter.size()).toBe(2);
    expect(limiter.check('a')).toMatchObject({ allowed: false });
  });

  it('満杯でも新しい鍵は自分の鍵で数え、最も古い鍵を消して空ける', () => {
    const { limiter, advance } = setup({ limit: 2, maxKeys: 2 });
    // a を上限まで使い切り、b で満杯にする（どちらも窓の中）
    expect(checkTimes(limiter, 'a', 2)).toEqual([{ allowed: true }, { allowed: true }]);
    advance(1);
    expect(limiter.check('b')).toEqual({ allowed: true });
    // c は最も古い a を追い出して自分の鍵を持ち、c だけの回数で数える
    expect(checkTimes(limiter, 'c', 3)).toEqual([
      { allowed: true },
      { allowed: true },
      { allowed: false, retryAfterSec: 60 },
    ]);
    expect(limiter.size()).toBe(2);
    // 次の新しい鍵 d は、残りのうち最も古い b を追い出す（c の制限は残る）
    expect(limiter.check('d')).toEqual({ allowed: true });
    expect(limiter.check('c')).toMatchObject({ allowed: false });
    expect(limiter.size()).toBe(2);
  });

  it('新しい鍵を大量に入れても、それぞれが自分の鍵で数えられ、size() は maxKeys を超えない', () => {
    const { limiter } = setup({ limit: 1, maxKeys: 10 });
    for (let i = 0; i < 1000; i += 1) {
      // 共有の鍵にまとめないので、新しい鍵の最初の要求は必ず通る
      expect(limiter.check(`k${i}`)).toEqual({ allowed: true });
      expect(limiter.size()).toBeLessThanOrEqual(10);
    }
    expect(limiter.size()).toBe(10);
  });

  it('既にある鍵の窓の中の要求では追い出さない', () => {
    const { limiter } = setup({ limit: 5, maxKeys: 2 });
    limiter.check('a');
    limiter.check('b');
    checkTimes(limiter, 'b', 3);
    expect(limiter.size()).toBe(2);
    expect(checkTimes(limiter, 'a', 4).every((r) => (r as { allowed: boolean }).allowed)).toBe(true);
    expect(limiter.check('a')).toMatchObject({ allowed: false });
  });
});

// 時計が戻ったときの扱い
describe('createFixedWindowLimiter: 時計が戻ったとき', () => {
  it('1 時間戻しても、同じ鍵の Retry-After は窓の長さを超えない', () => {
    const { limiter, advance } = setup({ limit: 1 });
    limiter.check('k');
    advance(-60 * 60 * 1000);
    const result = limiter.check('k');
    expect(result).toMatchObject({ allowed: false });
    expect((result as { retryAfterSec: number }).retryAfterSec).toBeLessThanOrEqual(MINUTE_WINDOW_MS / 1000);
    // 窓の開始は戻した今に合わせるので、そこから 60 秒で戻る
    advance(MINUTE_WINDOW_MS);
    expect(limiter.check('k')).toEqual({ allowed: true });
  });
});

// 引数の検査と、時計を渡さないときの既定
describe('createFixedWindowLimiter: 引数の検査と既定の時計', () => {
  it.each([
    [{ limit: -1, windowMs: 1, maxKeys: 1 }, /limit/],
    [{ limit: 1.5, windowMs: 1, maxKeys: 1 }, /limit/],
    [{ limit: 1, windowMs: 0, maxKeys: 1 }, /windowMs/],
    [{ limit: 1, windowMs: 1, maxKeys: 0 }, /maxKeys/],
    [{ limit: 1, windowMs: 1, maxKeys: Number.NaN }, /maxKeys/],
  ])('不正な値は throw する（%o）', (options, message) => {
    expect(() => createFixedWindowLimiter(options)).toThrow(message);
  });

  it('now を渡さなければ Date.now を使う', () => {
    const limiter = createFixedWindowLimiter({ limit: 1, windowMs: MINUTE_WINDOW_MS, maxKeys: 10 });
    expect(limiter.check('k')).toEqual({ allowed: true });
    expect(limiter.check('k')).toMatchObject({ allowed: false });
  });
});
