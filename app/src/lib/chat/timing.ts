/**
 * チャット API の段階ごとの所要時間の計測と、時間切れの補助。
 *
 * - 時刻は chatClock() で取る。テストでは __setChatClockForTest で差し替えられる（既定は Date.now）。
 * - ChatTimer は段階ごとの所要時間（ミリ秒）を測った順にためる。例外で終わった段階も、そこまでの時間を残す
 *   （失敗・時間切れのログにも、そこまでに測れた段階の時間を出すため）。
 * - ChatTimeoutError は「どの段階で時間切れになったか」を持つ。route はこれでログの理由と段階を書き分ける。
 */

let clockOverride: (() => number) | null = null;

/** 現在時刻（ミリ秒）。 */
export function chatClock(): number {
  return clockOverride ? clockOverride() : Date.now();
}

/** テスト専用。null を渡すと Date.now に戻す。本番（NODE_ENV=production）では throw する。 */
export function __setChatClockForTest(clock: (() => number) | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setChatClockForTest は本番では使えません');
  }
  clockOverride = clock;
}

/** 測る段階。ログでは `${段階}Ms` の項目名で出す。 */
export type ChatTimingStage =
  | 'admission'
  | 'areaLoad'
  | 'spotsAnchorsLoad'
  | 'knowledgeSearch'
  | 'knowledgeMeta'
  | 'knowledgeBody'
  | 'stage1CacheCreate'
  | 'stage1'
  | 'stage2';

/** 時間切れになりうる段階。 */
export type ChatTimeoutStage = 'areaLoad' | 'spotsAnchorsLoad' | 'knowledge' | 'stage1' | 'stage2';

/** 段階の時間切れ。cause は元の例外（生成サービスの時間切れなど。期限の使い切りなら無い）。 */
export class ChatTimeoutError extends Error {
  readonly stage: ChatTimeoutStage;
  readonly cause: unknown;

  constructor(stage: ChatTimeoutStage, options: { cause?: unknown } = {}) {
    super(`chat stage timed out: ${stage}`);
    this.name = 'ChatTimeoutError';
    this.stage = stage;
    this.cause = options.cause;
  }
}

export class ChatTimer {
  private readonly clock: () => number;
  readonly startedAt: number;
  private readonly durations: Partial<Record<ChatTimingStage, number>> = {};

  constructor(clock: () => number = chatClock) {
    this.clock = clock;
    this.startedAt = clock();
  }

  /** 計測の開始からの経過時間（ミリ秒）。 */
  elapsed(): number {
    return this.clock() - this.startedAt;
  }

  /** 外で測った時間を記録する。 */
  record(stage: ChatTimingStage, ms: number): void {
    this.durations[stage] = ms;
  }

  /** fn の所要時間を stage として記録する（fn が例外で終わっても記録する）。 */
  async measure<T>(stage: ChatTimingStage, fn: () => Promise<T>): Promise<T> {
    const startedAt = this.clock();
    try {
      return await fn();
    } finally {
      this.record(stage, this.clock() - startedAt);
    }
  }

  /** ログ用: 測れた段階だけを `${段階}Ms` で並べ、最後に全体の totalMs を付ける。 */
  toLogFields(): Record<string, number> {
    const fields: Record<string, number> = {};
    for (const [stage, ms] of Object.entries(this.durations)) {
      fields[`${stage}Ms`] = ms;
    }
    fields.totalMs = this.elapsed();
    return fields;
  }
}

/**
 * promise を ms まで待ち、間に合わなければ onTimeout() の例外で reject する。
 * promise そのものは止めない（中断の口が無い処理に使う）。負けた側の後からの reject は握りつぶす。
 */
export async function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
