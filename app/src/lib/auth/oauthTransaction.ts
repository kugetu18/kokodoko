/**
 * ログインの開始から callback までの一時的な状態（トランザクション Cookie）。
 *
 * state（CSRF 対策）・nonce（ID トークンの再利用対策）・PKCE の code_verifier と、
 * ログイン後の戻り先（returnTo）を署名付きの Cookie に入れて 10 分だけ保持する。
 * 戻り先は callback のクエリから読まず、ここに入れた検査済みの値だけを使う。
 */
import crypto from 'node:crypto';
import type { AuthConfig } from './config';
import { isEpochSeconds, nowSeconds, signValue, verifySignedValue } from './signedValue';

// 署名の用途の接頭辞（セッションの値をトランザクションとして通さない）
const TRANSACTION_PURPOSE = 'oauth-tx.v1.';
// トランザクションの寿命（秒）。Google の画面でアカウントを選ぶ時間を見込んで 10 分
export const TRANSACTION_MAX_AGE_SECONDS = 600;
// state・nonce・code_verifier の乱数のバイト数
const RANDOM_BYTES = 32;
// 戻り先の最大長（長すぎる値で Cookie を溢れさせない）
const MAX_RETURN_TO_LENGTH = 512;
// 戻り先として不適当なときの既定
export const DEFAULT_RETURN_TO = '/admin';

const SECURE_TRANSACTION_COOKIE = '__Host-kokodoko_oauth';
const PLAIN_TRANSACTION_COOKIE = 'kokodoko_oauth';

export interface OAuthTransaction {
  v: 1;
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

export function transactionCookieName(config: AuthConfig): string {
  return config.secureCookies ? SECURE_TRANSACTION_COOKIE : PLAIN_TRANSACTION_COOKIE;
}

function randomToken(): string {
  return crypto.randomBytes(RANDOM_BYTES).toString('base64url');
}

/** PKCE の S256 の code_challenge */
export function codeChallengeOf(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

/**
 * ログイン後の戻り先を検査する。同じ origin の相対パスだけを受け付け、パスとクエリだけを返す。
 * 不適当（外部・プロトコル相対・/auth 配下・長すぎる・URL として読めない）なら既定の /admin。
 */
export function sanitizeReturnTo(raw: string | null | undefined, appOrigin: string): string {
  if (typeof raw !== 'string') return DEFAULT_RETURN_TO;
  if (raw.length > MAX_RETURN_TO_LENGTH) return DEFAULT_RETURN_TO;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return DEFAULT_RETURN_TO;
  if (isUnderAuth(raw)) return DEFAULT_RETURN_TO;

  // URL の解釈ではタブ・改行が除かれるので、`/\t/` のように `//` に化けて読めない値もある。読めなければ既定にする
  let url: URL;
  try {
    url = new URL(raw, appOrigin);
  } catch {
    return DEFAULT_RETURN_TO;
  }
  if (url.origin !== appOrigin) return DEFAULT_RETURN_TO;
  // `/x/../auth/login` のように正規化すると /auth 配下になるものや、`/.//x` のように `//` で始まるパスになるものも弾く
  if (isUnderAuth(url.pathname) || url.pathname.startsWith('//')) return DEFAULT_RETURN_TO;
  return `${url.pathname}${url.search}`;
}

function isUnderAuth(pathname: string): boolean {
  return pathname === '/auth' || pathname.startsWith('/auth/');
}

/** 新しいトランザクションを作る（乱数はここで生成する） */
export function createTransaction(returnTo: string, now: number = nowSeconds()): OAuthTransaction {
  return {
    v: 1,
    state: randomToken(),
    nonce: randomToken(),
    codeVerifier: randomToken(),
    returnTo,
    exp: now + TRANSACTION_MAX_AGE_SECONDS,
  };
}

export function encodeTransaction(tx: OAuthTransaction, config: AuthConfig): string {
  return signValue(TRANSACTION_PURPOSE, tx, config.sessionSecret);
}

/** トランザクション Cookie の値を検証して読む。署名・形・期限のどれかが不正なら null */
export function decodeTransaction(
  value: string | undefined,
  config: AuthConfig,
  now: number = nowSeconds(),
): OAuthTransaction | null {
  if (value === undefined || value === '') return null;
  const payload = verifySignedValue(TRANSACTION_PURPOSE, value, config.sessionSecret);
  if (typeof payload !== 'object' || payload === null) return null;

  const { v, state, nonce, codeVerifier, returnTo, exp } = payload as Record<string, unknown>;
  if (
    v !== 1 ||
    typeof state !== 'string' ||
    typeof nonce !== 'string' ||
    typeof codeVerifier !== 'string' ||
    typeof returnTo !== 'string' ||
    !isEpochSeconds(exp)
  ) {
    return null;
  }
  if (exp <= now) return null;
  return { v, state, nonce, codeVerifier, returnTo, exp };
}
