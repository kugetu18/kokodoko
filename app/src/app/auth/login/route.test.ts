import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { codeChallengeOf, decodeTransaction } from '@/lib/auth/oauthTransaction';
import { __resetAuthLogFlagsForTest } from '@/lib/auth/responses';
import {
  authEnv,
  captureLogs,
  clearAuthEnv,
  findSetCookie,
  stubAuthEnv,
  TEST_CLIENT_ID,
  TEST_HTTP_ORIGIN,
  TEST_ORIGIN,
  testConfig,
} from '@/lib/auth/testing';
import { GET } from './route';

function request(query = '', host = 'localhost'): NextRequest {
  return new NextRequest(`http://${host}/auth/login${query}`, {
    headers: { host, 'x-forwarded-host': host },
  });
}

/** Set-Cookie からトランザクションを取り出して検証する */
function transactionOf(res: Response, name = '__Host-kokodoko_oauth', config = testConfig()) {
  const line = findSetCookie(res, name);
  const value = line?.split(';')[0].slice(name.length + 1);
  return { line, tx: decodeTransaction(value, config) };
}

let logLines: Array<Record<string, unknown>>;

// ログのフラグを戻し、ホストの env に依存しないよう 5 つとも未設定から始める
beforeEach(() => {
  __resetAuthLogFlagsForTest();
  clearAuthEnv();
  logLines = captureLogs();
});

describe('GET /auth/login: 設定済み', () => {
  // 正しい設定（https の APP_ORIGIN）で始める
  beforeEach(() => {
    stubAuthEnv(authEnv());
  });

  it('Google の同意画面へ 302。state・nonce・code_challenge はトランザクション Cookie と対応する', () => {
    const res = GET(request('?next=%2Fadmin%2Fknowledge'));
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const location = new URL(res.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const params = Object.fromEntries(location.searchParams);
    const { tx } = transactionOf(res);
    expect(tx).not.toBeNull();
    expect(params).toEqual({
      client_id: TEST_CLIENT_ID,
      redirect_uri: `${TEST_ORIGIN}/auth/callback`,
      response_type: 'code',
      scope: 'openid email',
      state: tx?.state,
      nonce: tx?.nonce,
      code_challenge: codeChallengeOf(tx?.codeVerifier ?? ''),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    expect(tx?.returnTo).toBe('/admin/knowledge');
  });

  it('トランザクション Cookie は __Host- 付き・HttpOnly・Secure・SameSite=Lax・Path=/・Max-Age=600・Domain なし', () => {
    const { line } = transactionOf(GET(request()));
    expect(line).toBeDefined();
    expect(line).toMatch(/; HttpOnly/i);
    expect(line).toMatch(/; Secure/i);
    expect(line).toMatch(/; SameSite=Lax/i);
    expect(line).toMatch(/; Path=\//);
    expect(line).toMatch(/; Max-Age=600/);
    expect(line).not.toMatch(/Domain=/i);
  });

  it('Host が evil.example でも redirect_uri は APP_ORIGIN から作る', () => {
    const location = new URL(GET(request('', 'evil.example')).headers.get('location') ?? '');
    expect(location.searchParams.get('redirect_uri')).toBe(`${TEST_ORIGIN}/auth/callback`);
  });

  it.each([
    ['next なし', ''],
    ['外部 URL', '?next=https%3A%2F%2Fevil.example%2F'],
    ['プロトコル相対', '?next=%2F%2Fevil.example'],
    ['/auth 配下', '?next=%2Fauth%2Fcallback'],
    ['URL として読めない', '?next=%2F%09%2F'],
  ])('戻り先が不適当なら 302 のまま /admin: %s', (_label, query) => {
    const res = GET(request(query));
    expect(res.status).toBe(302);
    expect(transactionOf(res).tx?.returnTo).toBe('/admin');
  });

  it('http の APP_ORIGIN では接頭辞なし・Secure なしの Cookie', () => {
    stubAuthEnv({ APP_ORIGIN: TEST_HTTP_ORIGIN });
    const http = testConfig({ appOrigin: TEST_HTTP_ORIGIN, secureCookies: false });
    const res = GET(request());
    const { line, tx } = transactionOf(res, 'kokodoko_oauth', http);
    expect(tx).not.toBeNull();
    expect(line).not.toMatch(/Secure/i);
    expect(findSetCookie(res, '__Host-kokodoko_oauth')).toBeUndefined();
    expect(new URL(res.headers.get('location') ?? '').searchParams.get('redirect_uri')).toBe(
      `${TEST_HTTP_ORIGIN}/auth/callback`,
    );
  });

  it('ログは出さない', () => {
    GET(request());
    expect(logLines).toHaveLength(0);
  });
});

describe('GET /auth/login: 未設定・設定の誤り', () => {
  it('開発で未設定なら 404', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(GET(request()).status).toBe(404);
  });

  it('本番で未設定なら 503', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = GET(request());
    expect(res.status).toBe(503);
    await expect(res.text()).resolves.toBe('管理機能は現在利用できません');
    expect(logLines.filter((l) => l.event === 'auth.config_missing')).toHaveLength(1);
  });

  it('一部だけ設定なら開発でも 503', () => {
    vi.stubEnv('NODE_ENV', 'development');
    stubAuthEnv({ APP_ORIGIN: TEST_ORIGIN });
    expect(GET(request()).status).toBe(503);
  });
});
