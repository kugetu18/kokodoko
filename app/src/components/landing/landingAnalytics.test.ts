import { NextRequest } from 'next/server';
import Script from 'next/script';
import { Children, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authEnv, clearAuthEnv, stubAuthEnv } from '@/lib/auth/testing';
import { ANALYTICS_ORIGIN } from '@/lib/security/analytics';
import { CSP_MODE, cspHeaderName } from '@/lib/security/csp';
import { middleware } from '@/middleware';
import LandingAnalytics from './LandingAnalytics';
import { ANALYTICS_BOOTSTRAP, ANALYTICS_TAG_URL } from './landingAnalyticsTag';
import { readLandingAnalyticsNonce } from './landingRequest';

// 画面の描画に届く要求ヘッダー（next/headers が返すもの）
let rendered: Headers;
vi.mock('next/headers', () => ({ headers: async () => rendered }));

/**
 * 要求を本物の middleware に通し、描画へ渡されるヘッダーを next/headers が返すようにする。
 * middleware と紹介ページは同じヘッダーの名前を別々に書いているので、つないで動かすことで綴りの食い違いを見つける
 */
function passThroughMiddleware(host: string, headers: Record<string, string> = {}): Response {
  const res = middleware(new NextRequest(`http://${host}/`, { headers: { host, ...headers } }));
  const names = res.headers.get('x-middleware-override-headers')?.split(',') ?? [];
  rendered = new Headers(names.map((name): [string, string] => [name, res.headers.get(`x-middleware-request-${name}`) ?? '']));
  return res;
}

const PRODUCTION_HOST = new URL(ANALYTICS_ORIGIN).host;

beforeEach(() => {
  clearAuthEnv();
  rendered = new Headers();
});

describe('アクセス解析の印と nonce の受け渡し', () => {
  it('本番の / では、応答の CSP と同じ nonce が読める', async () => {
    stubAuthEnv(authEnv({ APP_ORIGIN: ANALYTICS_ORIGIN }));
    const res = passThroughMiddleware(PRODUCTION_HOST);
    const nonce = await readLandingAnalyticsNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(res.headers.get(cspHeaderName(CSP_MODE))).toContain(`'nonce-${nonce}'`);
  });

  it('本番でなければ、外から印を付けて送っても null', async () => {
    stubAuthEnv(authEnv());
    passThroughMiddleware('localhost', { 'x-landing-analytics': '1', 'x-nonce': 'evil' });
    // nonce 自体は届いているが、印が無いので使わない
    expect(rendered.get('x-nonce')).not.toBeNull();
    expect(await readLandingAnalyticsNonce()).toBeNull();
  });
});

describe('LandingAnalytics', () => {
  it('使わない要求では、何も出さない', async () => {
    stubAuthEnv(authEnv());
    passThroughMiddleware('localhost');
    expect(await LandingAnalytics()).toBeNull();
  });

  it('使う要求では、起動用、タグの順に script を 2 つ出し、どちらにも nonce を付ける', async () => {
    stubAuthEnv(authEnv({ APP_ORIGIN: ANALYTICS_ORIGIN }));
    passThroughMiddleware(PRODUCTION_HOST);
    const nonce = await readLandingAnalyticsNonce();
    const fragment = (await LandingAnalytics()) as ReactElement<{ children: ReactElement[] }>;
    const scripts = Children.toArray(fragment.props.children) as ReactElement<Record<string, unknown>>[];

    expect(scripts.map((script) => script.type)).toEqual([Script, Script]);
    expect(scripts.map((script) => script.props.nonce)).toEqual([nonce, nonce]);
    expect(scripts[0].props.children).toBe(ANALYTICS_BOOTSTRAP);
    expect(scripts[0].props.src).toBeUndefined();
    expect(scripts[1].props.src).toBe(ANALYTICS_TAG_URL);
    // id が無いか重なると、next/script が同じものとみなして 2 つ目を足さないことがある
    expect(new Set(scripts.map((script) => script.props.id)).size).toBe(2);
  });
});
