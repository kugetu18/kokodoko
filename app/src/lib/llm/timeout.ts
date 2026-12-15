/**
 * 外部の生成サービスの呼び出しに時間切れを付ける補助（SDK を import しない）。
 *
 * - 呼び出しには毎回新しい AbortSignal を渡し、時間切れで abort する（SDK が中断に従えば接続も閉じられる）。
 * - SDK が中断に応じない場合（例: 認証ヘッダーの取得中で、まだ通信を始めていない）に備えて、
 *   Promise.race でも打ち切る。負けた側の後からの reject は握りつぶす（未処理の reject にしない）。
 * - 時間切れは CallTimeoutError を投げる。呼び出し側は isTimeoutLike で、SDK 自身の中断
 *   （AbortError / TimeoutError）とまとめて判定できる。
 */

/** 時間切れで打ち切ったことを表すエラー。 */
export class CallTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`timeout after ${timeoutMs}ms`);
    this.name = 'CallTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** 時間切れ（この補助の打ち切り、または fetch・SDK の中断）による失敗か。 */
export function isTimeoutLike(err: unknown): boolean {
  if (err instanceof CallTimeoutError) return true;
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * call(signal) を timeoutMs で打ち切る。timeoutMs は正の数であること（0 以下は呼び出さずに時間切れにする。
 * 既に abort 済みの signal を SDK に渡すと、SDK は abort の通知を待ち続けて中断されないため）。
 */
export async function callWithTimeout<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  if (!(timeoutMs > 0)) throw new CallTimeoutError(timeoutMs);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new CallTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    const pending = call(controller.signal);
    // 時間切れが先に決まったとき、pending の後からの reject が未処理にならないようにする。
    pending.catch(() => {});
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
