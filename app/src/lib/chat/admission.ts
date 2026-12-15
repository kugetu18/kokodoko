/**
 * チャットの受付（全体の切り替え・全体の 1 日の上限・来館者ごとの 1 日の上限）を 1 回のトランザクションで確かめ、
 * 断るときの応答を作る。/api/chat が入力の検査の後、エリアの読み込み（と AI の呼び出し）の前に呼ぶ。
 *
 * - オフ・期限切れ・設定が無い／おかしい・読み書きの失敗（例外）は 503（閉じる側に倒す）。
 * - 来館者の 1 日の上限・全体の 1 日の上限は 429 と Retry-After（次の日本時間 0 時までの秒数）。
 * - 断ったときのログに、来館者の番号と質問文は書かない（番号は同じ来館者の質問どうしを結びつけられてしまうため。
 *   質問文は、断った質問の内容は記録しないと来館者に約束しているため）。
 */
import { NextResponse } from 'next/server';
import { tryAdmitChat } from '@/lib/chatControl/operations';
import type { ChatAdmission } from '@/lib/chatControl/policy';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';
import type { ChatVisitor } from './visitorCookie';

/** 受付がオフ（または判定できない）ときの文言。 */
export const CHAT_CLOSED_MESSAGE = 'ただいまチャットは休止中です。';
/** 全体の 1 日の上限に達したときの文言。 */
export const CHAT_DAILY_LIMIT_MESSAGE = '本日の受付は終了しました。明日またお試しください。';

/** 来館者の 1 日の上限に達したときの文言。回数は設定の値から作る。 */
export function visitorDailyLimitMessage(limit: number): string {
  return `この端末（ブラウザー）から今日質問できる回数（${limit} 回）に達しました。明日（日本時間の 0 時から）また質問できます。`;
}

function errorResponse(status: number, message: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ success: false, error: message }, { status, headers });
}

/** text の中の来館者の番号を伏せる（例外の文言に文書のパスが入ることがあるため）。 */
function redact(text: string | undefined, visitorId: string): string | undefined {
  return text?.split(visitorId).join('[visitor]');
}

/** 受付の読み書きの例外を、来館者の番号を伏せてログ用の形にする。 */
function describeError(error: unknown, visitorId: string): Record<string, unknown> {
  if (error instanceof Error) {
    return { name: error.name, message: redact(error.message, visitorId), stack: redact(error.stack, visitorId) };
  }
  return { raw: redact(String(error), visitorId) };
}

/** 断った結果を応答にする（ログも出す）。 */
async function refusalResponse(admission: Exclude<ChatAdmission, { admitted: true }>): Promise<NextResponse> {
  switch (admission.reason) {
    case 'visitor_daily_limit':
    case 'daily_limit': {
      const retryAfterSec = admission.retryAfterSeconds;
      const visitor = admission.reason === 'visitor_daily_limit';
      await logger.warn({
        event: 'chat.rate_limited',
        scope: visitor ? 'visitor_daily' : 'global_daily',
        retryAfterSec,
      });
      const message = visitor ? visitorDailyLimitMessage(admission.dailyLimit) : CHAT_DAILY_LIMIT_MESSAGE;
      return errorResponse(429, message, { 'Retry-After': String(retryAfterSec) });
    }
    default:
      // オフ・期限切れ・文書が無い・形の異常。理由はログにだけ残す。
      await logger.warn({ event: 'chat.closed', reason: admission.reason });
      return errorResponse(503, CHAT_CLOSED_MESSAGE);
  }
}

/**
 * 質問を 1 件受け付けようとする。受け付けたら null、断るならそのまま返す応答。
 * visitorDailyLimit が 0 なら来館者ごとの上限を使わない（来館者の文書を読み書きしない）。
 */
export async function admitChatRequest(options: {
  now: number;
  visitor: ChatVisitor;
  visitorDailyLimit: number;
}): Promise<NextResponse | null> {
  const { now, visitor, visitorDailyLimit } = options;
  let admission: ChatAdmission;
  // 保存先の取得・トランザクションの失敗は、受け付けてよいか分からないので休止中として断る
  try {
    admission = await tryAdmitChat(getRepositories().chatControl, now, {
      id: visitor.id,
      isNew: visitor.issued,
      dailyLimit: visitorDailyLimit,
    });
  } catch (error) {
    await logger.error({ event: 'chat.admission_failed', error: describeError(error, visitor.id) });
    return errorResponse(503, CHAT_CLOSED_MESSAGE);
  }
  return admission.admitted ? null : refusalResponse(admission);
}
