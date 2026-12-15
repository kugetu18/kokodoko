/**
 * プロセスの中の順番待ち。同じキーの処理を、来た順に 1 件ずつ実行する（違うキーどうしは待たない）。
 *
 * - 本番のサーバー（Cloud Run）は最大 1 台なので、プロセスの中で順番をそろえれば、同じ対象への処理が
 *   重ならない。台数を 2 台以上に増やすと、別の台で動く処理とは順番がそろわないので効かなくなる。
 *   その場合は、データの保存先の側の排他（トランザクションや条件つきの更新）が別に要る。
 * - 待ちの状態は globalThis に置く。Next では、ルートごとに同じモジュールが別々に読み込まれることがあり、
 *   モジュールの変数に置くとルートごとに別の待ち行列になってしまうため。
 * - 待ちは waitTimeoutMs で打ち切る（SerialQueueTimeoutError）。要求は 60 秒で打ち切られるので、
 *   待ちが際限なくたまらないようにする。打ち切った要求は自分の処理を実行しないが、後ろに並んだ処理は、
 *   引き続き前の処理が終わるのを待つ（順番は崩れない）。
 * - 自分の番になった処理は、成功しても失敗しても必ず次に番を渡す。
 * - holdLimitMs を指定したときだけ、それを過ぎても終わらない処理は、その時点で次に番を渡す。処理が止まったままで、
 *   そのキーへの以後の要求がすべて待ちの打ち切りになるのを防ぐため。この場合は止まった処理と次の処理が重なりうるので、
 *   重なってもデータを壊さない処理（変換の順番待ち）にだけ指定する。
 * - holdLimitMs を指定しなければ、処理が終わるまで番を渡さない。処理が止まると、その間に並んだ後続はすべて
 *   待ちの打ち切りになる。重なると記録や画像を壊しうる処理（同じ対象の画像の登録・削除。upload.ts）はこちらにする。
 */

/** 待ちが長すぎて打ち切った。サーバー側の混雑として扱う。 */
export class SerialQueueTimeoutError extends Error {
  constructor(readonly key: string) {
    super(`順番待ちが時間内に終わりませんでした: ${key}`);
    this.name = 'SerialQueueTimeoutError';
  }
}

export interface SerialOptions {
  /** 自分の番が来るまで待つ上限（ミリ秒）。 */
  waitTimeoutMs: number;
  /**
   * 自分の番を持ち続ける上限（ミリ秒）。過ぎたら、処理が終わっていなくても次に番を渡す。
   * 省略したときは、処理が終わるまで番を渡さない（処理が重ならないことを優先する）。
   */
  holdLimitMs?: number;
}

interface SerialState {
  /** キーごとに、最後に並んだ処理が番を渡し終えたときに解決する Promise。 */
  tails: Map<string, Promise<void>>;
}

const STATE_KEY = Symbol.for('kokodoko.image.serialQueue');

function state(): SerialState {
  const holder = globalThis as unknown as Record<symbol, SerialState | undefined>;
  return (holder[STATE_KEY] ??= { tails: new Map() });
}

/** ms ミリ秒たったら解決する。待っている間もプロセスの終了を妨げない。戻り値の cancel で取り消す。 */
function delay(ms: number): { done: Promise<void>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return { done, cancel: () => clearTimeout(timer) };
}

/** key の順番待ちに並び、自分の番が来たら task を実行して結果を返す。 */
export async function runSerially<T>(key: string, task: () => Promise<T>, options: SerialOptions): Promise<T> {
  const { tails } = state();
  const previous = tails.get(key) ?? Promise.resolve();

  // 自分が番を渡したときに解決する Promise を作り、「前の処理 → 自分」を新しい最後尾にする
  let handOver!: () => void;
  const handedOver = new Promise<void>((resolve) => {
    handOver = resolve;
  });
  const tail = previous.then(() => handedOver);
  tails.set(key, tail);
  // 最後尾のまま番を渡し終えたら、キーを片付ける（後ろに誰か並んでいれば、その人が最後尾なので消さない）
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });

  try {
    // 前の処理が番を渡すまで待つ。上限を過ぎたら、自分の処理は実行せずに打ち切る
    const waitLimit = delay(options.waitTimeoutMs);
    const turn = await Promise.race([previous.then(() => 'ready' as const), waitLimit.done.then(() => 'timeout' as const)]);
    waitLimit.cancel();
    if (turn === 'timeout') throw new SerialQueueTimeoutError(key);

    // 自分の番。上限が指定されていれば、それを過ぎたら終わっていなくても次に番を渡す（無ければ終わるまで持つ）
    const holdLimit = options.holdLimitMs === undefined ? undefined : delay(options.holdLimitMs);
    void holdLimit?.done.then(handOver);
    try {
      return await task();
    } finally {
      holdLimit?.cancel();
    }
  } finally {
    // 成功・失敗・打ち切りのどれでも、必ず番を渡す（打ち切りのときは、前の処理が終わるまで後ろは待つ）
    handOver();
  }
}

/** 試験用：いま順番待ちの記録があるキーの一覧。 */
export function pendingSerialKeys(): string[] {
  return [...state().tails.keys()];
}
