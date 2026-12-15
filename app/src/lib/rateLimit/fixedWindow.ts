/**
 * 鍵（来館者の Cookie の番号など）ごとの固定窓のレート制限器。Next にも env にも依存しない純粋な実装。
 *
 * - 窓は鍵ごとに「その窓で最初に許可した要求の時刻」から windowMs。過ぎていたら今の時刻から始め直す。
 * - 許可した要求だけを数える。拒否した要求を数えると、連打しているあいだ窓が埋まり続けて戻れなくなるため。
 * - 上限が 0 なら制限しない。常に許可し、状態も持たない。
 * - 項目は窓の開始が古い順に並べておく（窓を始め直した鍵は消してから末尾に入れ直す）。
 *   新しい窓を始めるたびに、先頭から窓の過ぎた項目を消す（窓の長さを過ぎた項目はもう数える意味がない）。
 * - 鍵の数が上限に達したら、最も古い鍵を消して空ける。鍵（番号）は相手がいくらでも取り直せるので
 *   制限中の鍵を守る意味は無く、満杯のときに新しい鍵を共有の鍵にまとめると、満杯にされたあいだ
 *   新しい来館者全員が 1 つの鍵を分け合って断られてしまうため。
 * - 掃除は新しい窓を始めるときだけ行う。要求を処理していないあいだ CPU が割り当てられない実行環境でも
 *   動くよう、タイマー（setInterval）は使わない。
 * - 時計が戻って今の時刻が窓の開始より前になったら、窓の開始を今に合わせる。開始が未来のままだと
 *   経過時間が負になり、Retry-After が窓の長さより長くなるため。
 */

/** 1 分の窓の長さ（ミリ秒）。 */
export const MINUTE_WINDOW_MS = 60_000;

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSec: number };

export interface FixedWindowLimiterOptions {
  /** 窓ごとの上限回数。0 は制限しない。 */
  limit: number;
  /** 窓の長さ（ミリ秒）。 */
  windowMs: number;
  /** 個別に数える鍵の上限。達したら最も古い鍵を消して空ける。 */
  maxKeys: number;
  /** 現在時刻（ミリ秒）。テストで窓の境界を確かめるために差し替える。 */
  now?: () => number;
}

export interface FixedWindowLimiter {
  check(key: string): RateLimitResult;
  /** 今保持している項目の数。 */
  size(): number;
}

interface Entry {
  start: number;
  count: number;
}

function assertInteger(name: string, value: number, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} は ${min} 以上の整数で指定してください（現在値: ${value}）。`);
  }
}

// 窓の終わりまでの秒数を切り上げる。境界ちょうどで 0 秒と返すと即座の再送を招くため、最小は 1。
function secondsUntil(windowEnd: number, now: number): number {
  return Math.max(1, Math.ceil((windowEnd - now) / 1000));
}

export function createFixedWindowLimiter(options: FixedWindowLimiterOptions): FixedWindowLimiter {
  const { limit, windowMs, maxKeys } = options;
  const now = options.now ?? Date.now;
  assertInteger('limit', limit, 0);
  assertInteger('windowMs', windowMs, 1);
  assertInteger('maxKeys', maxKeys, 1);

  // 制限なしなら数える必要がないので、状態を持たない制限器を返す
  if (limit === 0) {
    return { check: () => ({ allowed: true }), size: () => 0 };
  }

  // 鍵 → 窓。Map は入れた順に並ぶので、先頭ほど窓の開始が古い
  const entries = new Map<string, Entry>();

  // 先頭から窓の過ぎた項目を消す。窓の開始が古い順に並んでいるので、窓の中の項目に当たったら止める
  function sweepExpired(at: number): void {
    for (const [key, entry] of entries) {
      if (at - entry.start < windowMs) return;
      entries.delete(key);
    }
  }

  // 最も古い鍵（先頭）を 1 つ消す。満杯（maxKeys は 1 以上）のときだけ呼ぶので、先頭は必ずある
  function evictOldest(): void {
    entries.delete(entries.keys().next().value as string);
  }

  function check(key: string): RateLimitResult {
    const at = now();
    const entry = entries.get(key);

    // ---- 既にある鍵：窓の中なら数える ----
    if (entry) {
      // 時計が戻ったときは、窓の開始を今より未来にしない（経過時間を 0 以上に保つ）
      entry.start = Math.min(entry.start, at);
      if (at - entry.start < windowMs) {
        if (entry.count >= limit) {
          return { allowed: false, retryAfterSec: secondsUntil(entry.start + windowMs, at) };
        }
        entry.count += 1;
        return { allowed: true };
      }
      // 窓が過ぎた鍵は、新しい鍵と同じく末尾に入れ直す（並び順を窓の開始の順に保つ）
      entries.delete(key);
    }

    // ---- 新しい窓：期限切れを消し、それでも満杯なら最も古い鍵を消してから入れる ----
    sweepExpired(at);
    if (entries.size >= maxKeys) evictOldest();
    // 上限は 1 以上なので、新しい窓の最初の要求は必ず許可する
    entries.set(key, { start: at, count: 1 });
    return { allowed: true };
  }

  return { check, size: () => entries.size };
}
