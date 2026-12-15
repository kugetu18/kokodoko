/**
 * 来館者の Cookie（ログインなしで AI チャットを使う来館者を、回数の制限のために見分ける番号）。
 *
 * - 中身は crypto.randomUUID() の UUID だけ。署名は付けない（番号はいくらでも取り直せるので、
 *   守る対象は「番号ごとの回数」だけで、番号そのものの正しさではないため）。
 * - 読むときは小文字の v4 UUID の形だけを受け付ける。形が違う値は Cookie なしと同じに扱い、新しく発行する。
 * - Secure と名前は APP_ORIGIN が https かどうかだけで決める（要求のヘッダーには頼らない）。
 *   https では __Host- 接頭辞付きの名前にして、Secure・Path=/・Domain なしをブラウザーに強制させる。
 * - 有効期間は日本時間の次の 0 時まで（1 日の上限の区切りと同じ）。
 */
import type { NextRequest, NextResponse } from 'next/server';
import { secondsUntilNextJstMidnight } from '@/lib/chatControl/policy';

/** https のときの Cookie の名前。 */
export const SECURE_VISITOR_COOKIE = '__Host-kokodoko_visitor';
/** http（ローカル開発など）のときの Cookie の名前。 */
export const PLAIN_VISITOR_COOKIE = 'kokodoko_visitor';

/** 受け付ける番号の形（小文字の v4 UUID）。crypto.randomUUID() が返す形と同じ。 */
const VISITOR_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Cookie の名前と Secure の組。 */
export interface VisitorCookieSettings {
  name: string;
  secure: boolean;
}

/** その要求の来館者。issued は、正しい Cookie が無くてこの要求で新しく発行した番号か。 */
export interface ChatVisitor {
  id: string;
  issued: boolean;
}

/** 来館者の番号として受け付ける形か（小文字の v4 UUID）。 */
export function isValidVisitorId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_ID_PATTERN.test(value);
}

/** APP_ORIGIN から Cookie の名前と Secure を決める。無ければ Secure なし・http 用の名前。 */
export function visitorCookieSettings(appOrigin: string | undefined): VisitorCookieSettings {
  const secure = appOrigin?.startsWith('https:') === true;
  return { name: secure ? SECURE_VISITOR_COOKIE : PLAIN_VISITOR_COOKIE, secure };
}

/**
 * 要求の Cookie から来館者を決める。正しい番号が無い・形が違うときは新しい番号を作る。
 * createId はテストで番号を固定するために差し替える。
 */
export function resolveChatVisitor(
  request: NextRequest,
  settings: VisitorCookieSettings,
  createId: () => string = () => crypto.randomUUID(),
): ChatVisitor {
  const value = request.cookies.get(settings.name)?.value;
  if (isValidVisitorId(value)) return { id: value, issued: false };
  return { id: createId(), issued: true };
}

/**
 * この要求で番号を発行したときだけ、応答に Set-Cookie を付ける（正しい Cookie があったときは付けない）。
 * 有効期間は日本時間の次の 0 時まで。端末の時計がずれていても効くよう、残りの秒数（Max-Age）で指定する
 * （Next は Max-Age から Expires も付ける）。
 */
export function applyVisitorCookie(
  response: NextResponse,
  visitor: ChatVisitor,
  settings: VisitorCookieSettings,
  now: number,
): NextResponse {
  if (!visitor.issued) return response;
  response.cookies.set(settings.name, visitor.id, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: settings.secure,
    maxAge: secondsUntilNextJstMidnight(now),
  });
  return response;
}
