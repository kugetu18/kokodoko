import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_ENV_NAMES } from '@/lib/auth/config';
import { __resetAuthLogFlagsForTest } from '@/lib/auth/responses';
import { createSessionValue, SESSION_MAX_AGE_SECONDS } from '@/lib/auth/session';
import { signValue } from '@/lib/auth/signedValue';
import {
  authEnv,
  captureLogs,
  clearAuthEnv,
  stubAuthEnv,
  TEST_EMAIL,
  TEST_HTTP_ORIGIN,
  TEST_ORIGIN,
  TEST_SESSION_SECRET,
  testConfig,
} from '@/lib/auth/testing';
import { config, middleware } from './middleware';

const SECURE_COOKIE = '__Host-kokodoko_session';
const PLAIN_COOKIE = 'kokodoko_session';

interface RequestInit {
  method?: string;
  cookie?: string;
  origin?: string;
  host?: string;
}

function request(pathAndQuery: string, init: RequestInit = {}): NextRequest {
  const headers: Record<string, string> = {};
  if (init.cookie !== undefined) headers.cookie = init.cookie;
  if (init.origin !== undefined) headers.origin = init.origin;
  const host = init.host ?? 'localhost';
  if (init.host !== undefined) {
    headers.host = host;
    headers['x-forwarded-host'] = host;
  }
  return new NextRequest(`http://${host}${pathAndQuery}`, { method: init.method ?? 'GET', headers });
}

/** NextResponse.next() が付ける目印。middleware が要求を通したことを表す */
function passedThrough(res: Response): boolean {
  return res.headers.get('x-middleware-next') === '1';
}

/** 有効なセッション Cookie（https の名前） */
function sessionCookie(email = TEST_EMAIL): string {
  return `${SECURE_COOKIE}=${createSessionValue(email, testConfig())}`;
}

let logLines: Array<Record<string, unknown>>;

function logsOf(event: string): Array<Record<string, unknown>> {
  return logLines.filter((line) => line.event === event);
}

beforeEach(() => {
  // NODE_ENV を本番にする前に呼ぶ（本番では throw するため）
  __resetAuthLogFlagsForTest();
  // ホストの env に依存しないよう、空にする（空は未設定として読まれる）
  clearAuthEnv();
  logLines = captureLogs();
});

describe('middleware: 公開パス', () => {
  it.each([
    ['GET', '/api/health'],
    ['HEAD', '/api/health'],
    ['GET', '/g/anchor-1'],
    ['GET', '/'],
    ['HEAD', '/'],
    ['GET', '/privacy'],
    ['HEAD', '/privacy'],
    ['POST', '/api/chat'],
    ['GET', '/api/maps/areas/a.png'],
    ['GET', '/_next/image'],
    ['GET', '/favicon.ico'],
    ['HEAD', '/favicon.ico'],
    ['GET', '/icon.svg'],
    ['HEAD', '/icon.svg'],
    ['GET', '/apple-icon.png'],
    ['HEAD', '/apple-icon.png'],
    ['GET', '/auth/login'],
    ['GET', '/auth/callback'],
    ['POST', '/auth/logout'],
    ['GET', '/auth/denied'],
    ['GET', '/auth/signed-out'],
  ])('設定済みでもセッションなしで通る: %s %s', (method, pathname) => {
    stubAuthEnv(authEnv());
    expect(passedThrough(middleware(request(pathname, { method })))).toBe(true);
  });

  it('本番で未設定でも紹介ページ・来館者画面と死活確認は止めない', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(passedThrough(middleware(request('/')))).toBe(true);
    expect(passedThrough(middleware(request('/', { method: 'HEAD' })))).toBe(true);
    expect(passedThrough(middleware(request('/g/anchor-1')))).toBe(true);
    expect(passedThrough(middleware(request('/privacy')))).toBe(true);
    expect(passedThrough(middleware(request('/api/chat', { method: 'POST' })))).toBe(true);
    expect(passedThrough(middleware(request('/api/health')))).toBe(true);
    expect(logsOf('auth.config_missing')).toHaveLength(0);
  });

  it('ログインの route は設定の確認を route 側に任せて通す', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(passedThrough(middleware(request('/auth/login')))).toBe(true);
    expect(passedThrough(middleware(request('/auth/callback')))).toBe(true);
    expect(passedThrough(middleware(request('/auth/logout', { method: 'POST' })))).toBe(true);
  });

  it.each(['/auth/denied', '/auth/signed-out'])('結果の画面 %s: 本番で未設定・設定の誤りは 503', async (pathname) => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = middleware(request(pathname));
    expect(res.status).toBe(503);
    await expect(res.text()).resolves.toBe('管理機能は現在利用できません');
    stubAuthEnv({ APP_ORIGIN: TEST_ORIGIN });
    vi.stubEnv('NODE_ENV', 'development');
    expect(middleware(request(pathname)).status).toBe(503);
  });

  it.each(['/auth/denied', '/auth/signed-out'])('結果の画面 %s: 開発で未設定は 404', (pathname) => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(middleware(request(pathname)).status).toBe(404);
    expect(passedThrough(middleware(request(pathname)))).toBe(false);
  });
});

describe('middleware: 設定済み・セッションなし', () => {
  // 正しい設定（https の APP_ORIGIN）で始める
  beforeEach(() => {
    stubAuthEnv(authEnv());
  });

  it('画面の GET はログインへ 307。戻り先はパスとクエリをエンコードして渡す', () => {
    const res = middleware(request('/admin/areas/a-1?tab=map&x=1'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      `${TEST_ORIGIN}/auth/login?next=${encodeURIComponent('/admin/areas/a-1?tab=map&x=1')}`,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('www-authenticate')).toBeNull();
  });

  it('HEAD もログインへ 307。/api（末尾スラッシュなし）は画面扱い', () => {
    expect(middleware(request('/admin', { method: 'HEAD' })).status).toBe(307);
    expect(middleware(request('/api')).status).toBe(307);
  });

  it('Host・X-Forwarded-Host が evil.example でも、リダイレクト先は APP_ORIGIN', () => {
    const res = middleware(request('/admin', { host: 'evil.example' }));
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/auth/login?next=%2Fadmin`);
    expect(res.headers.get('location')?.startsWith(`${TEST_ORIGIN}/`)).toBe(true);
  });

  it('API は 401 と JSON の本文（WWW-Authenticate なし）', async () => {
    const res = middleware(request('/api/areas'));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    await expect(res.json()).resolves.toEqual({ success: false, error: '認証が必要です' });
  });

  it('画面への GET 以外は 401 と短いテキストの本文', async () => {
    const res = middleware(request('/admin', { method: 'POST', origin: TEST_ORIGIN }));
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    await expect(res.text()).resolves.toBe('認証が必要です');
  });

  it.each([
    ['GET', '/api/chat'],
    ['POST', '/api/maps/areas/a.png'],
    ['POST', '/g/anchor-1'],
    ['GET', '/auth/login/'],
    ['DELETE', '/auth/logout'],
  ])('保護パスはセッションなしで通さない: %s %s', (method, pathname) => {
    const res = middleware(request(pathname, { method }));
    expect(passedThrough(res)).toBe(false);
    expect([307, 401]).toContain(res.status);
  });

  // '/privacy/' は、middleware に直接渡したときの判定。実際のサーバーでは Next が先に '/privacy' へ 308 で転送する
  it.each(['/privacy/', '/privacy/xxx', '/privacyabc', '/Privacy', '/privacy.html'])(
    '/privacy に似たパス %s を middleware に渡すと、セッションなしならログインへ 307',
    (pathname) => {
      const res = middleware(request(pathname));
      expect(passedThrough(res)).toBe(false);
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe(
        `${TEST_ORIGIN}/auth/login?next=${encodeURIComponent(pathname)}`,
      );
    },
  );

  it('全 QR の一覧 /admin/anchors は、セッションなしならログインへ 307', () => {
    const res = middleware(request('/admin/anchors'));
    expect(passedThrough(res)).toBe(false);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${TEST_ORIGIN}/auth/login?next=%2Fadmin%2Fanchors`);
  });

  // 紹介ページの公開は `/` の完全一致だけ。別の綴りは保護のまま（`//` は middleware に直接渡したときの判定）
  it.each(['/index', '/index.html', '//'])('/ に似たパス %s は、セッションなしならログインへ 307', (pathname) => {
    const res = middleware(request(pathname));
    expect(passedThrough(res)).toBe(false);
    expect(res.status).toBe(307);
  });

  it('/ への POST は、セッションなしなら 401（読み取りだけを公開にしている）', () => {
    const res = middleware(request('/', { method: 'POST', origin: TEST_ORIGIN }));
    expect(passedThrough(res)).toBe(false);
    expect(res.status).toBe(401);
  });

  it('/privacy への POST は、セッションなしなら 401', () => {
    expect(middleware(request('/privacy', { method: 'POST', origin: TEST_ORIGIN })).status).toBe(401);
  });

  it.each<[string, () => string]>([
    ['改ざん', () => `${sessionCookie()}x`],
    [
      '期限切れ',
      () => {
        const issuedAt = Math.floor(Date.now() / 1000) - SESSION_MAX_AGE_SECONDS - 1;
        return `${SECURE_COOKIE}=${createSessionValue(TEST_EMAIL, testConfig(), issuedAt)}`;
      },
    ],
    [
      '寿命が長すぎる',
      () => {
        const now = Math.floor(Date.now() / 1000);
        const payload = { v: 1, email: TEST_EMAIL, iat: now, exp: now + SESSION_MAX_AGE_SECONDS + 1 };
        return `${SECURE_COOKIE}=${signValue('session.v1.', payload, TEST_SESSION_SECRET)}`;
      },
    ],
    ['許可リストに無い', () => sessionCookie('removed@example.com')],
    ['http 用の名前（https では読まない）', () => `${PLAIN_COOKIE}=${createSessionValue(TEST_EMAIL, testConfig())}`],
  ])('無効なセッション（%s）は通さない', (_label, cookie) => {
    expect(middleware(request('/admin', { cookie: cookie() })).status).toBe(307);
    expect(middleware(request('/api/areas', { cookie: cookie() })).status).toBe(401);
  });

  it('許可リストからメールアドレスを外すと、発行済みのセッションも通らなくなる', () => {
    const cookie = sessionCookie();
    expect(passedThrough(middleware(request('/admin', { cookie })))).toBe(true);
    stubAuthEnv({ ADMIN_ALLOWED_EMAILS: 'other@example.com' });
    expect(middleware(request('/admin', { cookie })).status).toBe(307);
  });

  it('認証の失敗はログに出さない', () => {
    middleware(request('/admin'));
    middleware(request('/api/areas', { cookie: `${sessionCookie()}x` }));
    expect(logLines).toHaveLength(0);
  });
});

describe('middleware: 設定済み・セッションあり', () => {
  // 正しい設定（https の APP_ORIGIN）で始める
  beforeEach(() => {
    stubAuthEnv(authEnv());
  });

  it('GET・HEAD は Origin なしで通る', () => {
    const cookie = sessionCookie();
    expect(passedThrough(middleware(request('/admin', { cookie })))).toBe(true);
    expect(passedThrough(middleware(request('/api/areas', { cookie, method: 'HEAD' })))).toBe(true);
  });

  it('許可リストの大文字小文字・空白の違いは問わない', () => {
    stubAuthEnv({ ADMIN_ALLOWED_EMAILS: '  ADMIN@Example.com ' });
    expect(passedThrough(middleware(request('/admin', { cookie: sessionCookie() })))).toBe(true);
  });

  it('更新の要求は Origin が APP_ORIGIN と一致すれば通る', () => {
    const res = middleware(request('/api/areas', { method: 'POST', cookie: sessionCookie(), origin: TEST_ORIGIN }));
    expect(passedThrough(res)).toBe(true);
  });

  it.each([
    ['Origin なし', undefined],
    ['別のサイト', 'https://evil.example'],
    ['末尾スラッシュ', `${TEST_ORIGIN}/`],
    ['scheme 違い', 'http://app.example.com'],
    ['null', 'null'],
  ])('更新の要求で Origin が一致しなければ 403: %s', async (_label, origin) => {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const res = middleware(request('/api/areas/a-1', { method, cookie: sessionCookie(), origin }));
      expect(res.status).toBe(403);
      expect(passedThrough(res)).toBe(false);
    }
    const api = middleware(request('/api/areas', { method: 'POST', cookie: sessionCookie(), origin }));
    await expect(api.json()).resolves.toEqual({ success: false, error: 'この操作は許可されていません' });
    const page = middleware(request('/admin', { method: 'POST', cookie: sessionCookie(), origin }));
    expect(page.status).toBe(403);
    expect(page.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  });

  it('http の APP_ORIGIN では Secure なしの名前の Cookie を読む', () => {
    stubAuthEnv({ APP_ORIGIN: TEST_HTTP_ORIGIN });
    const http = testConfig({ appOrigin: TEST_HTTP_ORIGIN, secureCookies: false });
    const cookie = `${PLAIN_COOKIE}=${createSessionValue(TEST_EMAIL, http)}`;
    expect(passedThrough(middleware(request('/admin', { cookie })))).toBe(true);
    expect(middleware(request('/admin', { cookie: sessionCookie() })).status).toBe(307);
    expect(middleware(request('/admin')).headers.get('location')).toBe(
      `${TEST_HTTP_ORIGIN}/auth/login?next=%2Fadmin`,
    );
  });
});

describe('middleware: 未設定・設定の誤り', () => {
  it('本番で未設定なら 503（中立の文言、no-store）。ログは 1 回だけで、変数名だけを出す', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    const res = middleware(request('/admin', { cookie: sessionCookie() }));
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('www-authenticate')).toBeNull();
    await expect(res.text()).resolves.toBe('管理機能は現在利用できません');

    expect(middleware(request('/admin/anchors')).status).toBe(503);
    expect(middleware(request('/api/areas', { method: 'POST' })).status).toBe(503);

    const logs = logsOf('auth.config_missing');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: 'ERROR', missing: [...AUTH_ENV_NAMES], invalid: [] });
  });

  it.each([
    ['production', 'クライアント ID だけ'],
    ['development', 'クライアント ID だけ'],
    ['test', 'クライアント ID だけ'],
  ])('%s で一部だけ設定（%s）なら 503', (nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    stubAuthEnv({ ADMIN_OAUTH_CLIENT_ID: 'client-1' });
    expect(middleware(request('/admin')).status).toBe(503);
    expect(logsOf('auth.config_missing')[0]).toMatchObject({
      missing: ['ADMIN_OAUTH_CLIENT_SECRET', 'ADMIN_SESSION_SECRET', 'ADMIN_ALLOWED_EMAILS', 'APP_ORIGIN'],
      invalid: [],
    });
  });

  it.each(['production', 'development'])('%s で値が不正なら 503。値はログに出さない', (nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    stubAuthEnv(authEnv({ ADMIN_SESSION_SECRET: 'too-short-secret' }));
    expect(middleware(request('/admin', { cookie: sessionCookie() })).status).toBe(503);
    const logs = logsOf('auth.config_missing');
    expect(logs[0]).toMatchObject({ missing: [], invalid: ['ADMIN_SESSION_SECRET'] });
    expect(JSON.stringify(logLines)).not.toContain('too-short-secret');
  });

  it('開発で未設定なら認証なしで通す。warn は 1 回だけ', () => {
    vi.stubEnv('NODE_ENV', 'development');

    expect(passedThrough(middleware(request('/admin')))).toBe(true);
    expect(passedThrough(middleware(request('/api/areas', { method: 'POST' })))).toBe(true);

    const logs = logsOf('auth.disabled_in_development');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: 'WARNING' });
    expect(logsOf('auth.config_missing')).toHaveLength(0);
  });

  it('NODE_ENV=test（本番以外）で未設定でも通す', () => {
    expect(passedThrough(middleware(request('/admin')))).toBe(true);
  });
});

describe('__resetAuthLogFlagsForTest', () => {
  it('ログのフラグを戻し、次の要求で再びログを出す', () => {
    vi.stubEnv('NODE_ENV', 'development');
    middleware(request('/admin'));
    vi.stubEnv('NODE_ENV', 'test');
    __resetAuthLogFlagsForTest();
    vi.stubEnv('NODE_ENV', 'development');
    middleware(request('/admin'));
    expect(logsOf('auth.disabled_in_development')).toHaveLength(2);
  });

  it('本番では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __resetAuthLogFlagsForTest()).toThrow('must not be called in production');
  });
});

// matcher は Next が静的に読む値なので、実際の判定関数に渡して確かめる。
// 実験版の API のため、Next を上げて消えたらこの describe だけ外す
describe('config.matcher', () => {
  it('Node ランタイムで動かす', () => {
    expect(config.runtime).toBe('nodejs');
  });

  it.each([
    '/',
    '/admin',
    '/admin/anchors',
    '/admin/areas/area-1',
    '/admin/areas/area-1/knowledge',
    '/admin/knowledge',
    '/admin/operations',
    '/g/anchor-1',
    '/privacy',
    '/privacy/xxx',
    '/api/admin/chat-control',
    '/api/anchors',
    '/api/anchors/anchor-1',
    '/api/areas',
    '/api/areas/area-1',
    '/api/areas/area-1/map',
    '/api/chat',
    '/api/health',
    '/api/knowledge',
    '/api/knowledge/k-1',
    '/api/maps/areas/a.png',
    '/api/spots',
    '/api/spots/spot-1',
    '/api/spots/spot-1/image',
    '/_next/image?url=x',
    '/_next/data/build-id/index.json',
    '/robots.txt',
    '/__auth_probe',
    // 除外は区切りの位置まで一致したときだけ。似た名前のパスは middleware に届く
    '/_next/staticx',
    '/_next/staticx/a.js',
    '/_next/static.js',
    '/favicon.ico/x',
    '/favicon.icoevil',
    '/favicon.ico.bak',
    '/x/favicon.ico',
    '/x/_next/static/a.js',
  ])('middleware を通す: %s', (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  it.each(['/_next/static/chunks/main.js', '/_next/static/', '/_next/static', '/favicon.ico'])(
    'middleware を通さない: %s',
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    },
  );
});

// チャットの切り替えの画面と管理用 API が、ほかの管理画面と同じく守られること。
describe('middleware: チャットの切り替え', () => {
  // 正しい設定（https の APP_ORIGIN）で始める。
  beforeEach(() => {
    stubAuthEnv(authEnv());
  });

  it('middleware を通るパスである', () => {
    expect(unstable_doesMiddlewareMatch({ config, url: '/admin/chat' })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: '/api/admin/chat-control' })).toBe(true);
  });

  it('セッションなしでは、画面はログインへ 307、API は 401', () => {
    const page = middleware(request('/admin/chat'));
    expect(page.status).toBe(307);
    expect(page.headers.get('location')).toBe(`${TEST_ORIGIN}/auth/login?next=%2Fadmin%2Fchat`);
    const api = middleware(request('/api/admin/chat-control', { method: 'POST', origin: TEST_ORIGIN }));
    expect(api.status).toBe(401);
  });

  it('セッションありでも、Origin が無い・違う POST は 403。一致すれば通す', () => {
    const cookie = sessionCookie();
    expect(middleware(request('/api/admin/chat-control', { method: 'POST', cookie })).status).toBe(403);
    expect(
      middleware(request('/api/admin/chat-control', { method: 'POST', cookie, origin: 'https://evil.example' })).status,
    ).toBe(403);
    expect(
      passedThrough(middleware(request('/api/admin/chat-control', { method: 'POST', cookie, origin: TEST_ORIGIN }))),
    ).toBe(true);
    expect(passedThrough(middleware(request('/admin/chat', { cookie })))).toBe(true);
  });
});
