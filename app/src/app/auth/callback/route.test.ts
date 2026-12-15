import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetJwksCacheForTest } from '@/lib/auth/googleOidc';
import { createTransaction, encodeTransaction, type OAuthTransaction } from '@/lib/auth/oauthTransaction';
import { __resetAuthLogFlagsForTest } from '@/lib/auth/responses';
import { createSessionValue, verifySessionValue } from '@/lib/auth/session';
import { signValue } from '@/lib/auth/signedValue';
import {
  authEnv,
  captureLogs,
  clearAuthEnv,
  createSigningKey,
  findSetCookie,
  idTokenClaims,
  signIdToken,
  stubAuthEnv,
  stubGoogleFetch,
  TEST_EMAIL,
  TEST_HTTP_ORIGIN,
  TEST_ORIGIN,
  TEST_SESSION_SECRET,
  testConfig,
} from '@/lib/auth/testing';
import { GET } from './route';

const TX_COOKIE = '__Host-kokodoko_oauth';
const SESSION_COOKIE = '__Host-kokodoko_session';
const FAILED = `${TEST_ORIGIN}/auth/signed-out?reason=failed`;
const DENIED = `${TEST_ORIGIN}/auth/denied`;
// RSA 鍵の生成は重いので、ファイル全体で使い回す
const KEY = createSigningKey('kid-1');

let logLines: Array<Record<string, unknown>>;
let tx: OAuthTransaction;

function now(): number {
  return Math.floor(Date.now() / 1000);
}

/** callback への要求。既定では正しいトランザクション Cookie と state・code を付ける */
function request(
  options: { query?: string; txCookie?: string | null; extraCookie?: string; host?: string } = {},
): NextRequest {
  const host = options.host ?? 'localhost';
  const query = options.query ?? `?code=auth-code-1&state=${tx.state}`;
  const cookies: string[] = [];
  const txCookie = options.txCookie === undefined ? `${TX_COOKIE}=${encodeTransaction(tx, testConfig())}` : options.txCookie;
  if (txCookie !== null) cookies.push(txCookie);
  if (options.extraCookie !== undefined) cookies.push(options.extraCookie);
  const headers: Record<string, string> = { host, 'x-forwarded-host': host };
  if (cookies.length > 0) headers.cookie = cookies.join('; ');
  return new NextRequest(`http://${host}/auth/callback${query}`, { headers });
}

/** 指定のクレームで署名した ID トークンを返す Google を用意する */
function googleReturns(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
  return stubGoogleFetch({
    token: signIdToken(KEY, idTokenClaims(tx.nonce, now(), claims), header),
    jwks: [KEY.jwk],
  });
}

function logsOf(event: string) {
  return logLines.filter((line) => line.event === event);
}

/** 同じ属性・Max-Age=0 で Cookie を消す Set-Cookie か */
function isDeletion(res: Response, name: string): boolean {
  const line = findSetCookie(res, name);
  if (line === undefined) return false;
  return (
    line.startsWith(`${name}=;`) &&
    /; Max-Age=0(;|$)/.test(line) &&
    /; Path=\/(;|$)/.test(line) &&
    /; HttpOnly/i.test(line) &&
    /; SameSite=Lax/i.test(line) &&
    !/Domain=/i.test(line) &&
    (!name.startsWith('__Host-') || /; Secure/i.test(line))
  );
}

/** 応答とログの要点（失敗・拒否の判定を 1 回の比較で確かめるため） */
function summarize(res: Response) {
  const session = findSetCookie(res, SESSION_COOKIE);
  return {
    status: res.status,
    location: res.headers.get('location'),
    session: session === undefined ? 'none' : isDeletion(res, SESSION_COOKIE) ? 'deleted' : 'issued',
    // トランザクション Cookie: none = Set-Cookie なし、deleted = 同じ属性で消す、other = それ以外
    transaction:
      findSetCookie(res, TX_COOKIE) === undefined ? 'none' : isDeletion(res, TX_COOKIE) ? 'deleted' : 'other',
    logs: logLines.filter((line) => String(line.event).startsWith('auth.login_')),
  };
}

/**
 * 失敗のときの要点（ログインはやり直さず、理由コードだけをログに出す）。
 * トランザクションを確かめ終えた後の失敗は Cookie を消し、確かめられなかった失敗は Cookie に触れない
 */
function failed(reason: string, transaction: 'deleted' | 'none' = 'deleted') {
  return {
    status: 303,
    location: FAILED,
    session: 'none',
    transaction,
    logs: [{ severity: 'WARNING', message: 'auth.login_failed', event: 'auth.login_failed', reason }],
  };
}

/** 拒否のときの要点（既存のセッション Cookie も消し、メールアドレスはログに出さない） */
function denied(reason: string) {
  return {
    status: 303,
    location: DENIED,
    session: 'deleted',
    transaction: 'deleted',
    logs: [{ severity: 'WARNING', message: 'auth.login_denied', event: 'auth.login_denied', reason }],
  };
}

// ログのフラグと JWKS のキャッシュを戻し、正しい設定と新しいトランザクションから始める
beforeEach(() => {
  __resetAuthLogFlagsForTest();
  __resetJwksCacheForTest();
  clearAuthEnv();
  stubAuthEnv(authEnv());
  logLines = captureLogs();
  tx = createTransaction('/admin/areas?x=1');
});

describe('GET /auth/callback: 許可', () => {
  it('セッション Cookie を発行し、トランザクションの戻り先へ 303', async () => {
    const stub = googleReturns();
    const res = await GET(request());

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/admin/areas?x=1`);
    expect(res.headers.get('cache-control')).toBe('no-store');

    // セッション Cookie の属性と中身
    const line = findSetCookie(res, SESSION_COOKIE) ?? '';
    expect(line).toMatch(/; Max-Age=43200/);
    expect(line).toMatch(/; HttpOnly/i);
    expect(line).toMatch(/; Secure/i);
    expect(line).toMatch(/; SameSite=Lax/i);
    expect(line).toMatch(/; Path=\//);
    expect(line).not.toMatch(/Domain=/i);
    const value = line.split(';')[0].slice(SESSION_COOKIE.length + 1);
    expect(verifySessionValue(value, testConfig())).toEqual({ email: TEST_EMAIL });

    expect(isDeletion(res, TX_COOKIE)).toBe(true);
    // コードの交換には Cookie の code_verifier を送る
    expect(stub.tokenBodies()[0].get('code')).toBe('auth-code-1');
    expect(stub.tokenBodies()[0].get('code_verifier')).toBe(tx.codeVerifier);
    // 成功のログのメールアドレスは伏せる（完全なアドレスはどのログにも出さない）
    expect(logsOf('auth.login_succeeded')).toEqual([expect.objectContaining({ email: 'a***@e***.com' })]);
    expect(JSON.stringify(logLines)).not.toContain(TEST_EMAIL);
  });

  it('ログにトークン・コードを出さない', async () => {
    googleReturns();
    await GET(request());
    const text = JSON.stringify(logLines);
    expect(text).not.toContain('auth-code-1');
    expect(text).not.toContain('access-token-x');
    expect(text).not.toContain(tx.nonce);
  });

  it('Host・X-Forwarded-Host が evil.example でもリダイレクト先は APP_ORIGIN', async () => {
    googleReturns();
    const res = await GET(request({ host: 'evil.example' }));
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/admin/areas?x=1`);
  });

  it('許可リストとの照合は前後の空白と大文字小文字を問わない（セッションは小文字で発行）', async () => {
    stubAuthEnv({ ADMIN_ALLOWED_EMAILS: '  Admin@EXAMPLE.com  ' });
    googleReturns({ email: ' ADMIN@example.COM ' });
    const res = await GET(request());
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/admin/areas?x=1`);
    const value = (findSetCookie(res, SESSION_COOKIE) ?? '').split(';')[0].slice(SESSION_COOKIE.length + 1);
    expect(JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString())).toMatchObject({ email: TEST_EMAIL });
  });

  it('クエリの値を戻り先に使わない（トランザクションの値だけを使う）', async () => {
    googleReturns();
    const res = await GET(request({ query: `?code=c&state=${tx.state}&next=https%3A%2F%2Fevil.example` }));
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/admin/areas?x=1`);
  });

  it('http の APP_ORIGIN では接頭辞なし・Secure なしの Cookie を使う', async () => {
    stubAuthEnv({ APP_ORIGIN: TEST_HTTP_ORIGIN });
    const http = testConfig({ appOrigin: TEST_HTTP_ORIGIN, secureCookies: false });
    googleReturns();
    const res = await GET(request({ txCookie: `kokodoko_oauth=${encodeTransaction(tx, http)}` }));
    expect(res.headers.get('location')).toBe(`${TEST_HTTP_ORIGIN}/admin/areas?x=1`);
    expect(findSetCookie(res, 'kokodoko_session')).not.toMatch(/Secure/i);
    expect(isDeletion(res, 'kokodoko_oauth')).toBe(true);
  });
});

describe('GET /auth/callback: 拒否', () => {
  it('許可リストに無いメールアドレスは /auth/denied。既存のセッション Cookie も消す', async () => {
    googleReturns({ email: 'stranger@example.com' });
    const res = await GET(
      request({ extraCookie: `${SESSION_COOKIE}=${createSessionValue(TEST_EMAIL, testConfig())}` }),
    );
    expect(summarize(res)).toEqual(denied('not_allowed'));
  });

  it.each([
    ['admin@example.co'],
    ['admin@example.com.evil.example'],
    ['a.dmin@example.com'],
    ['admin+x@example.com'],
    ['x-admin@example.com'],
  ])('完全一致だけを許す: %s', async (email) => {
    googleReturns({ email });
    expect(summarize(await GET(request()))).toEqual(denied('not_allowed'));
  });

  it.each([
    ['false', false],
    ['文字列の "true"', 'true'],
    ['1', 1],
    ['無い', undefined],
  ])('email_verified が %s なら拒否', async (_label, value) => {
    googleReturns({ email_verified: value });
    expect(summarize(await GET(request()))).toEqual(denied('email_unverified'));
  });

  it('email が無ければ拒否', async () => {
    googleReturns({ email: undefined });
    expect(summarize(await GET(request()))).toEqual(denied('email_unverified'));
  });
});

describe('GET /auth/callback: トランザクションを確かめられない失敗（Cookie を消さない）', () => {
  it('トランザクション Cookie が無ければ失敗', async () => {
    const stub = googleReturns();
    expect(summarize(await GET(request({ txCookie: null })))).toEqual(failed('invalid_transaction', 'none'));
    expect(stub.fetch).not.toHaveBeenCalled();
  });

  it('トランザクション Cookie の改ざん・期限切れは失敗', async () => {
    googleReturns();
    const tampered = await GET(request({ txCookie: `${TX_COOKIE}=${encodeTransaction(tx, testConfig())}x` }));
    expect(summarize(tampered)).toEqual(failed('invalid_transaction', 'none'));
    logLines.length = 0;
    const expired = { ...tx, exp: now() - 1 };
    const res = await GET(
      request({ txCookie: `${TX_COOKIE}=${signValue('oauth-tx.v1.', expired, TEST_SESSION_SECRET)}` }),
    );
    expect(summarize(res)).toEqual(failed('invalid_transaction', 'none'));
  });

  it('セッション Cookie の値をトランザクションとして使えない', async () => {
    googleReturns();
    const session = createSessionValue(TEST_EMAIL, testConfig());
    const res = await GET(request({ txCookie: `${TX_COOKIE}=${session}` }));
    expect(summarize(res)).toEqual(failed('invalid_transaction', 'none'));
  });

  it.each([
    ['違う state', '?code=c&state=other-state'],
    ['state なし', '?code=c'],
    ['空の state', '?code=c&state='],
  ])('error なしで state が一致しなければ失敗: %s', async (_label, query) => {
    const stub = googleReturns();
    expect(summarize(await GET(request({ query })))).toEqual(failed('state_mismatch', 'none'));
    expect(stub.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['state なし', '?error=access_denied'],
    ['違う state', '?error=access_denied&state=other-state'],
  ])('error 付きでも state が確かめられなければ state_mismatch で、Cookie を消さない: %s', async (_label, query) => {
    const stub = googleReturns();
    expect(summarize(await GET(request({ query })))).toEqual(failed('state_mismatch', 'none'));
    expect(stub.fetch).not.toHaveBeenCalled();
  });

  it('error 付きでトランザクション Cookie が無ければ invalid_transaction で、Cookie を消さない', async () => {
    const res = await GET(request({ query: `?error=access_denied&state=${tx.state}`, txCookie: null }));
    expect(summarize(res)).toEqual(failed('invalid_transaction', 'none'));
  });

  it('トランザクションを確かめる前の想定外の例外は、Cookie を消さずに失敗', async () => {
    vi.spyOn(URLSearchParams.prototype, 'get').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(summarize(await GET(request()))).toEqual(failed('unexpected_error', 'none'));
  });
});

describe('GET /auth/callback: トランザクションを確かめた後の失敗（Cookie を消す）', () => {
  it('Cookie と state が正しく、クエリに error があれば、Google に問い合わせずに失敗（説明文はログに出さない）', async () => {
    const stub = googleReturns();
    const res = await GET(
      request({ query: `?error=access_denied&error_description=secret-detail&state=${tx.state}` }),
    );
    expect(summarize(res)).toEqual(failed('provider_error'));
    expect(stub.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(logLines)).not.toContain('secret-detail');
    expect(JSON.stringify(logLines)).not.toContain('access_denied');
  });

  it('code が無ければ失敗', async () => {
    googleReturns();
    expect(summarize(await GET(request({ query: `?state=${tx.state}` })))).toEqual(failed('missing_code'));
    logLines.length = 0;
    expect(summarize(await GET(request({ query: `?code=&state=${tx.state}` })))).toEqual(failed('missing_code'));
  });

  it('コードの交換の失敗は失敗（Google のエラー本文はログに出さない）', async () => {
    stubGoogleFetch({
      token: () => Response.json({ error: 'invalid_grant', error_description: 'secret-detail' }, { status: 400 }),
    });
    expect(summarize(await GET(request()))).toEqual(failed('token_request_failed'));
    expect(JSON.stringify(logLines)).not.toContain('secret-detail');
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>, string]>([
    ['nonce の不一致', { nonce: 'other-nonce' }, {}, 'id_token_nonce'],
    ['alg が HS256', {}, { alg: 'HS256' }, 'id_token_alg'],
    ['iss の不一致', { iss: 'https://evil.example' }, {}, 'id_token_iss'],
    ['aud の不一致', { aud: 'other-client' }, {}, 'id_token_aud'],
    ['aud が配列', { aud: ['test-client.apps.googleusercontent.com'] }, {}, 'id_token_aud'],
    ['期限切れ', { exp: Math.floor(Date.now() / 1000) - 120 }, {}, 'id_token_expired'],
  ])('ID トークンの検証の失敗は失敗: %s', async (_label, claims, header, reason) => {
    googleReturns(claims, header);
    expect(summarize(await GET(request()))).toEqual(failed(reason));
  });

  it('トークンの応答が読めなければ失敗', async () => {
    stubGoogleFetch({
      token: () =>
        ({
          ok: true,
          json: () => Promise.reject(new SyntaxError('bad json')),
        }) as unknown as Response,
    });
    expect(summarize(await GET(request()))).toEqual(failed('token_response_invalid'));
  });

  it('想定外の例外（OidcError 以外）も失敗として扱い、トランザクション Cookie を消す', async () => {
    // state の読み取りは通し、code の読み取りで想定外の例外を起こす
    const original = URLSearchParams.prototype.get;
    vi.spyOn(URLSearchParams.prototype, 'get').mockImplementation(function (this: URLSearchParams, name: string) {
      if (name === 'code') throw new Error('boom');
      return original.call(this, name);
    });
    expect(summarize(await GET(request()))).toEqual(failed('unexpected_error'));
  });
});

describe('GET /auth/callback: 未設定・設定の誤り', () => {
  it('開発で未設定なら 404、本番で未設定なら 503。Google に問い合わせない', async () => {
    clearAuthEnv();
    const stub = googleReturns();
    vi.stubEnv('NODE_ENV', 'development');
    expect((await GET(request())).status).toBe(404);
    vi.stubEnv('NODE_ENV', 'production');
    expect((await GET(request())).status).toBe(503);
    expect(stub.fetch).not.toHaveBeenCalled();
  });

  it('値が不正なら 503', async () => {
    stubAuthEnv({ APP_ORIGIN: 'https://app.example.com/' });
    expect((await GET(request())).status).toBe(503);
  });
});
