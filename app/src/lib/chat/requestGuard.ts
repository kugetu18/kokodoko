/**
 * チャット API の入口の守り。本文を読む前（request.json() や Firestore・LLM の呼び出しの前）に、
 * (1) 本文の大きさ、(2) 来館者（Cookie の番号）ごとの 1 分あたりの回数を確かめ、通さないときだけ応答を返す。
 *
 * 1 分の回数はプロセス内で数える。インスタンスが複数あれば実際の上限は「設定値 × インスタンス数」になり、
 * インスタンスが止まると数え直しになる（来館者の連打の抑止が目的で、厳密な上限ではない）。
 * 1 日の上限は Firestore で数える（lib/chatControl）。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import {
  MINUTE_WINDOW_MS,
  createFixedWindowLimiter,
  type FixedWindowLimiter,
} from '@/lib/rateLimit/fixedWindow';

/**
 * 本文の大きさの上限（バイト）。メッセージは 500 文字まで（UTF-8 や JSON のエスケープを含めても数 KB）なので、
 * areaId・anchor を足しても十分に収まる。大きな JSON を送られて全部読まされるのを防ぐ。
 */
export const MAX_CHAT_BODY_BYTES = 16 * 1024;

/**
 * 1 分の回数を数える鍵（来館者の番号）の上限。1 項目はおよそ 200 バイトなので、上限でも約 2MB に収まる。
 * 満杯になったら最も古い鍵から消す（番号は相手がいくらでも取り直せるので鍵を守る意味が無く、
 * 共有の鍵にまとめると、満杯にされたあいだ新しい来館者全員が 1 つの鍵を分け合ってしまうため）。
 */
export const MAX_RATE_LIMIT_KEYS = 10_000;

const BODY_TOO_LARGE_MESSAGE = '送信された内容が大きすぎます';
/** 1 分の連打止めで断るときの文言。来館者の画面はこの文言をそのまま表示する。 */
export const BURST_LIMITED_MESSAGE =
  '続けて質問できる回数を超えました。1 分ほど待ってから、もう一度お試しください。';

// プロセスに 1 つの制限器。env の不正値の throw を呼び出し側の try に乗せるため、最初の要求で作る。
let limiter: FixedWindowLimiter | null = null;

function getLimiter(): FixedWindowLimiter {
  limiter ??= createFixedWindowLimiter({
    limit: env.chatRateLimitPerMinute,
    windowMs: MINUTE_WINDOW_MS,
    maxKeys: MAX_RATE_LIMIT_KEYS,
  });
  return limiter;
}

function errorResponse(status: number, message: string, headers: Record<string, string> = {}) {
  return NextResponse.json(
    { success: false, error: message },
    { status, headers: { 'Cache-Control': 'no-store', ...headers } }
  );
}

/**
 * Content-Length を検査する。通すなら null、通さないなら 411・413 の応答。
 * チャンク転送などで長さが分からない要求は、読んでみるまで大きさが分からないので受け付けない（411）。
 * Number('') や Number('1e3') を通さないよう、数字だけの形を先に見る。
 * 本文の実体ではなく申告された長さだけを見ればよいのは、Node の HTTP サーバーが Content-Length の
 * バイト数を超えて本文を読まないため（超えた分は本文として渡らない）。申告と実体がずれるのは、
 * NextRequest を直接組み立てる単体テストの中だけ。
 */
export function checkChatBodySize(request: NextRequest): NextResponse | null {
  const raw = request.headers.get('content-length');
  if (raw === null || !/^\d+$/.test(raw.trim())) {
    return errorResponse(411, BODY_TOO_LARGE_MESSAGE);
  }
  if (Number(raw.trim()) > MAX_CHAT_BODY_BYTES) {
    return errorResponse(413, BODY_TOO_LARGE_MESSAGE);
  }
  return null;
}

/**
 * 来館者の番号ごとの 1 分あたりの回数を確かめる。通すなら null、超えていれば 429 と Retry-After。
 * 番号はログに書かない（同じ来館者の質問どうしを結びつけられてしまうため）。
 * env の値が不正なら throw する（呼び出し側の 500 の経路に乗せる）。
 */
export function checkChatBurstLimit(visitorId: string): NextResponse | null {
  const result = getLimiter().check(visitorId);
  if (result.allowed) return null;
  void logger.warn({ event: 'chat.rate_limited', scope: 'minute', retryAfterSec: result.retryAfterSec });
  return errorResponse(429, BURST_LIMITED_MESSAGE, { 'Retry-After': String(result.retryAfterSec) });
}

/** テスト専用。制限器を捨て、次の要求で env から作り直させる。本番（NODE_ENV=production）では throw する。 */
export function __resetChatRequestGuardForTest(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__resetChatRequestGuardForTest must not be called in production');
  }
  limiter = null;
}
