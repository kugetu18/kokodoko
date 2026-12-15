/**
 * 管理画面のセッション Cookie（サーバーが署名して発行する。サーバー側に保存はしない）。
 *
 * 寿命は発行から 12 時間で、延長しない。検証のたびに今の許可リストと照らし、
 * 許可リストから外したメールアドレスのセッションはその時点で無効にする。
 *
 * 検証は同期処理（HMAC と許可リストの照合だけ）で、middleware から呼べる。
 */
import type { AuthConfig } from './config';
import { isEpochSeconds, nowSeconds, signValue, verifySignedValue } from './signedValue';

// 署名の用途の接頭辞（他の用途の署名付きの値をセッションとして通さない）
const SESSION_PURPOSE = 'session.v1.';
// セッションの寿命（秒）。12 時間
export const SESSION_MAX_AGE_SECONDS = 43200;
// 発行時刻が未来にずれていても許す幅（秒）。サーバー間の時計のずれを吸収する
const CLOCK_SKEW_SECONDS = 60;

const SECURE_SESSION_COOKIE = '__Host-kokodoko_session';
const PLAIN_SESSION_COOKIE = 'kokodoko_session';

export interface SessionPayload {
  v: 1;
  email: string;
  iat: number;
  exp: number;
}

/** NextResponse.cookies.set に渡す属性 */
export interface CookieAttributes {
  httpOnly: true;
  sameSite: 'lax';
  path: '/';
  secure: boolean;
  maxAge: number;
}

/**
 * 認証用 Cookie の共通属性。Domain は付けない（発行したホストだけに送らせる）。
 * Secure は APP_ORIGIN の scheme だけで決める（要求のヘッダーには頼らない）。
 */
export function authCookieAttributes(config: AuthConfig, maxAge: number): CookieAttributes {
  return { httpOnly: true, sameSite: 'lax', path: '/', secure: config.secureCookies, maxAge };
}

/** https では __Host- 接頭辞付きの名前（Secure・Path=/・Domain なしをブラウザーに強制させる） */
export function sessionCookieName(config: AuthConfig): string {
  return config.secureCookies ? SECURE_SESSION_COOKIE : PLAIN_SESSION_COOKIE;
}

/** 正規化済みのメールアドレスでセッションの値を作る */
export function createSessionValue(email: string, config: AuthConfig, now: number = nowSeconds()): string {
  const payload: SessionPayload = { v: 1, email, iat: now, exp: now + SESSION_MAX_AGE_SECONDS };
  return signValue(SESSION_PURPOSE, payload, config.sessionSecret);
}

/**
 * セッションの値を検証し、有効ならメールアドレスを返す。
 * 署名・版・期限・発行時刻・寿命の長さ・許可リストのどれかが不正なら null。
 */
export function verifySessionValue(
  value: string | undefined,
  config: AuthConfig,
  now: number = nowSeconds(),
): { email: string } | null {
  if (value === undefined || value === '') return null;
  const payload = verifySignedValue(SESSION_PURPOSE, value, config.sessionSecret);
  if (typeof payload !== 'object' || payload === null) return null;

  // 形の検査（数値の比較の前に、整数であることを確かめる。NaN は比較をすり抜けるため）
  const { v, email, iat, exp } = payload as Record<string, unknown>;
  if (v !== 1 || typeof email !== 'string' || !isEpochSeconds(iat) || !isEpochSeconds(exp)) return null;

  // 期限と発行時刻（寿命が規定より長い値は、鍵の漏えいなどで作られたものとみなして拒む）
  if (exp <= now) return null;
  if (iat > now + CLOCK_SKEW_SECONDS) return null;
  if (exp - iat > SESSION_MAX_AGE_SECONDS) return null;

  // 今の許可リストに残っているか
  if (!config.allowedEmails.includes(email)) return null;
  return { email };
}
