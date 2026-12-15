/**
 * 認証のテストで共有する道具（テストからだけ import する。アプリのコードからは使わない）。
 *
 *   - 5 つの環境変数を揃える・空にする
 *   - generateKeyPairSync の RSA 鍵で Google の ID トークンを模して署名する
 *   - fetch を差し替え、Google のトークン・JWKS の応答を返す（実際の通信はしない）
 */
import crypto from 'node:crypto';
import { vi } from 'vitest';
import type { AuthConfig, AuthEnvName } from './config';
import { GOOGLE_JWKS_URI, GOOGLE_TOKEN_ENDPOINT } from './googleOidc';

export const TEST_CLIENT_ID = 'test-client.apps.googleusercontent.com';
export const TEST_CLIENT_SECRET = 'test-client-secret';
export const TEST_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
export const TEST_ORIGIN = 'https://app.example.com';
export const TEST_HTTP_ORIGIN = 'http://localhost:3000';
export const TEST_EMAIL = 'admin@example.com';

/** 正しく揃った 5 つの環境変数（上書きしたいものだけ渡す） */
export function authEnv(overrides: Partial<Record<AuthEnvName, string>> = {}): Record<AuthEnvName, string> {
  return {
    ADMIN_OAUTH_CLIENT_ID: TEST_CLIENT_ID,
    ADMIN_OAUTH_CLIENT_SECRET: TEST_CLIENT_SECRET,
    ADMIN_SESSION_SECRET: TEST_SESSION_SECRET,
    ADMIN_ALLOWED_EMAILS: `${TEST_EMAIL}, Other@Example.com`,
    APP_ORIGIN: TEST_ORIGIN,
    ...overrides,
  };
}

/** 環境変数を設定する。空文字は未設定として読まれる */
export function stubAuthEnv(values: Partial<Record<AuthEnvName, string>>): void {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

/** ホストの env に依存しないよう、5 つとも空（未設定）にする */
export function clearAuthEnv(): void {
  stubAuthEnv({
    ADMIN_OAUTH_CLIENT_ID: '',
    ADMIN_OAUTH_CLIENT_SECRET: '',
    ADMIN_SESSION_SECRET: '',
    ADMIN_ALLOWED_EMAILS: '',
    APP_ORIGIN: '',
  });
}

/** 環境変数を通さずに作る設定（純関数のテスト向け） */
export function testConfig(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    clientId: TEST_CLIENT_ID,
    clientSecret: TEST_CLIENT_SECRET,
    sessionSecret: TEST_SESSION_SECRET,
    allowedEmails: [TEST_EMAIL, 'other@example.com'],
    appOrigin: TEST_ORIGIN,
    secureCookies: true,
    ...overrides,
  };
}

export interface TestSigningKey {
  kid: string;
  privateKey: crypto.KeyObject;
  jwk: crypto.JsonWebKey;
}

export function createSigningKey(kid: string): TestSigningKey {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** RS256 で署名した ID トークン。header を上書きすれば alg や kid を差し替えられる */
export function signIdToken(
  key: TestSigningKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): string {
  const head = b64url({ alg: 'RS256', typ: 'JWT', kid: key.kid, ...header });
  const body = b64url(claims);
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`, 'ascii'), key.privateKey);
  return `${head}.${body}.${signature.toString('base64url')}`;
}

/** Google が発行する ID トークンのクレーム（上書きしたいものだけ渡す） */
export function idTokenClaims(nonce: string, now: number, overrides: Record<string, unknown> = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: TEST_CLIENT_ID,
    sub: '1234567890',
    email: TEST_EMAIL,
    email_verified: true,
    nonce,
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
}

export interface GoogleFetchStub {
  fetch: ReturnType<typeof vi.fn>;
  /** JWKS を取りに来た回数 */
  jwksCalls: () => number;
  /** トークンの交換に送られた本文 */
  tokenBodies: () => URLSearchParams[];
}

/**
 * fetch を差し替える。token には ID トークンの文字列か、そのまま返す Response を渡す。
 * jwks には公開鍵の一覧か、そのまま返す Response を渡す。
 */
export function stubGoogleFetch(options: {
  token?: string | (() => Response | Promise<Response>);
  jwks?: crypto.JsonWebKey[] | (() => Response | Promise<Response>);
  jwksCacheControl?: string | null;
}): GoogleFetchStub {
  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === GOOGLE_TOKEN_ENDPOINT) {
      if (typeof options.token === 'function') return options.token();
      return Response.json({ access_token: 'access-token-x', id_token: options.token, token_type: 'Bearer' });
    }
    if (url === GOOGLE_JWKS_URI) {
      if (typeof options.jwks === 'function') return options.jwks();
      const cacheControl = options.jwksCacheControl === undefined ? 'public, max-age=600' : options.jwksCacheControl;
      const headers: Record<string, string> = cacheControl === null ? {} : { 'Cache-Control': cacheControl };
      return Response.json({ keys: options.jwks }, { headers });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const callsTo = (target: string) =>
    fetchMock.mock.calls.filter(([input]) => String(input) === target);
  return {
    fetch: fetchMock,
    jwksCalls: () => callsTo(GOOGLE_JWKS_URI).length,
    tokenBodies: () =>
      callsTo(GOOGLE_TOKEN_ENDPOINT).map(([, init]) => new URLSearchParams(String((init as RequestInit).body))),
  };
}

/** Set-Cookie の生の文字列から、名前の一致する 1 件を探す */
export function findSetCookie(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
}

/** stdout に書かれる JSON のログを集める */
export function captureLogs(): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
  return lines;
}
