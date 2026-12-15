import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAuthLogFlagsForTest } from '@/lib/auth/responses';
import { createSessionValue } from '@/lib/auth/session';
import {
  authEnv,
  captureLogs,
  clearAuthEnv,
  findSetCookie,
  stubAuthEnv,
  TEST_EMAIL,
  TEST_HTTP_ORIGIN,
  TEST_ORIGIN,
  testConfig,
} from '@/lib/auth/testing';
import { POST } from './route';

function request(origin: string | undefined, host = 'localhost'): NextRequest {
  const headers: Record<string, string> = {
    host,
    'x-forwarded-host': host,
    cookie: `__Host-kokodoko_session=${createSessionValue(TEST_EMAIL, testConfig())}`,
  };
  if (origin !== undefined) headers.origin = origin;
  return new NextRequest(`http://${host}/auth/logout`, { method: 'POST', headers });
}

// ログのフラグを戻し、ホストの env に依存しないよう 5 つとも未設定から始める
beforeEach(() => {
  __resetAuthLogFlagsForTest();
  clearAuthEnv();
  captureLogs();
});

describe('POST /auth/logout: 設定済み', () => {
  // 正しい設定（https の APP_ORIGIN）で始める
  beforeEach(() => {
    stubAuthEnv(authEnv());
  });

  it('Origin が一致すればセッション Cookie を同じ属性・Max-Age=0 で消し、ログアウト画面へ 303', () => {
    const res = POST(request(TEST_ORIGIN));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/auth/signed-out`);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const line = findSetCookie(res, '__Host-kokodoko_session');
    expect(line).toMatch(/^__Host-kokodoko_session=;/);
    expect(line).toMatch(/; Max-Age=0/);
    expect(line).toMatch(/; Path=\//);
    expect(line).toMatch(/; Secure/i);
    expect(line).toMatch(/; HttpOnly/i);
    expect(line).toMatch(/; SameSite=Lax/i);
    expect(line).not.toMatch(/Domain=/i);
  });

  it('Host が evil.example でもリダイレクト先は APP_ORIGIN', () => {
    expect(POST(request(TEST_ORIGIN, 'evil.example')).headers.get('location')).toBe(`${TEST_ORIGIN}/auth/signed-out`);
  });

  it.each([
    ['Origin なし', undefined],
    ['別のサイト', 'https://evil.example'],
    ['末尾スラッシュ', `${TEST_ORIGIN}/`],
    ['null', 'null'],
    ['Host と同じ origin', 'http://localhost'],
  ])('Origin が一致しなければ 403 で Cookie を消さない: %s', async (_label, origin) => {
    const res = POST(request(origin));
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toEqual([]);
    await expect(res.text()).resolves.toBe('この操作は許可されていません');
  });

  it('http の APP_ORIGIN では接頭辞なしの Cookie を Secure なしで消す', () => {
    stubAuthEnv({ APP_ORIGIN: TEST_HTTP_ORIGIN });
    const res = POST(request(TEST_HTTP_ORIGIN));
    expect(res.headers.get('location')).toBe(`${TEST_HTTP_ORIGIN}/auth/signed-out`);
    const line = findSetCookie(res, 'kokodoko_session');
    expect(line).toMatch(/; Max-Age=0/);
    expect(line).not.toMatch(/Secure/i);
  });
});

describe('POST /auth/logout: 未設定・設定の誤り', () => {
  it('開発で未設定なら 404、本番で未設定なら 503', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(POST(request(TEST_ORIGIN)).status).toBe(404);
    vi.stubEnv('NODE_ENV', 'production');
    expect(POST(request(TEST_ORIGIN)).status).toBe(503);
  });

  it('値が不正なら 503', () => {
    stubAuthEnv(authEnv({ ADMIN_ALLOWED_EMAILS: ',' }));
    expect(POST(request(TEST_ORIGIN)).status).toBe(503);
  });
});
