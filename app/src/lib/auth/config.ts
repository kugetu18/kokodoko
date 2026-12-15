/**
 * 管理画面の Google ログインの設定を読み、状態を決める（middleware・/auth の route・管理画面の layout で共有する）。
 *
 * 状態は 3 つ:
 *   - unset       5 つの環境変数がすべて未設定
 *   - configured  5 つすべてが設定済みで、値も正しい
 *   - invalid     それ以外（一部だけ設定、または値が不正）
 *
 * 環境ごとの扱い（resolveAuthGate）:
 *   - configured             → 認証する
 *   - unset かつ本番         → 閉じる（503）
 *   - unset かつ本番以外     → 認証なしで通す（ローカル開発とテストの手順を変えないため）
 *   - invalid                → どの環境でも閉じる（503。設定の誤りなので黙って開けない）
 *
 * 設定の不備はログ用に変数名の一覧（missing / invalid）だけを返し、値そのものは返さない。
 */
import { env } from '@/lib/env';

export const AUTH_ENV_NAMES = [
  'ADMIN_OAUTH_CLIENT_ID',
  'ADMIN_OAUTH_CLIENT_SECRET',
  'ADMIN_SESSION_SECRET',
  'ADMIN_ALLOWED_EMAILS',
  'APP_ORIGIN',
] as const;

export type AuthEnvName = (typeof AUTH_ENV_NAMES)[number];

// HMAC-SHA256 の鍵として推測に耐える長さの下限
export const MIN_SESSION_SECRET_LENGTH = 32;

// http を許すのはループバックだけ（CI とローカルの Docker は NODE_ENV=production で http のまま動くため）
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface AuthConfig {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  /** trim して小文字にした許可メールアドレス（1 件以上） */
  allowedEmails: readonly string[];
  /** 末尾のスラッシュもパスも無い origin（例: https://app.example.com） */
  appOrigin: string;
  /** APP_ORIGIN が https か。Cookie の Secure と名前（__Host- 接頭辞）を決める */
  secureCookies: boolean;
}

export type AuthConfigState =
  | { state: 'unset' }
  | { state: 'configured'; config: AuthConfig }
  | { state: 'invalid'; missing: AuthEnvName[]; invalid: AuthEnvName[] };

export type AuthGate =
  | { kind: 'configured'; config: AuthConfig }
  | { kind: 'disabled' }
  | { kind: 'unavailable'; missing: AuthEnvName[]; invalid: AuthEnvName[] };

/** メールアドレスの比較用の形（前後の空白を除いて小文字にする）。ドットの除去などの独自の正規化はしない */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** カンマ区切りの許可リストを分け、正規化して空の要素を除く */
export function parseAllowedEmails(raw: string): string[] {
  return raw
    .split(',')
    .map(normalizeEmail)
    .filter((email) => email !== '');
}

/** APP_ORIGIN が origin だけの形（パス・末尾スラッシュなし）で、https またはループバックの http か */
export function isValidAppOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname);
}

/** 環境変数を読み、設定の状態を返す。呼ぶたびに現在の env を読む */
export function readAuthConfigState(): AuthConfigState {
  const raw: Record<AuthEnvName, string | undefined> = {
    ADMIN_OAUTH_CLIENT_ID: env.adminOAuthClientId,
    ADMIN_OAUTH_CLIENT_SECRET: env.adminOAuthClientSecret,
    ADMIN_SESSION_SECRET: env.adminSessionSecret,
    ADMIN_ALLOWED_EMAILS: env.adminAllowedEmails,
    APP_ORIGIN: env.appOrigin,
  };

  const missing = AUTH_ENV_NAMES.filter((name) => raw[name] === undefined);
  if (missing.length === AUTH_ENV_NAMES.length) return { state: 'unset' };

  const invalid: AuthEnvName[] = [];
  const sessionSecret = raw.ADMIN_SESSION_SECRET;
  if (sessionSecret !== undefined && sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
    invalid.push('ADMIN_SESSION_SECRET');
  }
  const allowedEmails = raw.ADMIN_ALLOWED_EMAILS === undefined ? [] : parseAllowedEmails(raw.ADMIN_ALLOWED_EMAILS);
  if (raw.ADMIN_ALLOWED_EMAILS !== undefined && allowedEmails.length === 0) {
    invalid.push('ADMIN_ALLOWED_EMAILS');
  }
  const appOrigin = raw.APP_ORIGIN;
  if (appOrigin !== undefined && !isValidAppOrigin(appOrigin)) {
    invalid.push('APP_ORIGIN');
  }

  if (
    missing.length > 0 ||
    invalid.length > 0 ||
    raw.ADMIN_OAUTH_CLIENT_ID === undefined ||
    raw.ADMIN_OAUTH_CLIENT_SECRET === undefined ||
    sessionSecret === undefined ||
    appOrigin === undefined
  ) {
    return { state: 'invalid', missing, invalid };
  }

  return {
    state: 'configured',
    config: {
      clientId: raw.ADMIN_OAUTH_CLIENT_ID,
      clientSecret: raw.ADMIN_OAUTH_CLIENT_SECRET,
      sessionSecret,
      allowedEmails,
      appOrigin,
      secureCookies: appOrigin.startsWith('https:'),
    },
  };
}

/** 設定の状態に環境（本番かどうか）を合わせて、要求をどう扱うかを決める */
export function resolveAuthGate(): AuthGate {
  const current = readAuthConfigState();
  if (current.state === 'configured') return { kind: 'configured', config: current.config };
  if (current.state === 'invalid') {
    return { kind: 'unavailable', missing: current.missing, invalid: current.invalid };
  }
  // この字面で書く。ビルド時に NODE_ENV が定数に置き換えられ、本番のバンドルでは常に閉じる側になる
  if (process.env.NODE_ENV === 'production') {
    return { kind: 'unavailable', missing: [...AUTH_ENV_NAMES], invalid: [] };
  }
  return { kind: 'disabled' };
}
