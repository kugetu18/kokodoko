import { describe, expect, it } from 'vitest';
import {
  buildCsp,
  CSP_MODE,
  cspHeaderName,
  NON_DOCUMENT_TARGET,
  resolveCspTarget,
  type CspTarget,
} from './csp';

const NONCE = 'AAECAwQFBgcICQoLDA0ODw==';
const PAGE: CspTarget = { kind: 'document', allowAnalytics: false };
const PAGE_WITH_ANALYTICS: CspTarget = { kind: 'document', allowAnalytics: true };
const production = { nonce: NONCE, isDevelopment: false };
const development = { nonce: NONCE, isDevelopment: true };

const NON_DOCUMENT_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** ポリシーをディレクティブごとに分ける */
function directives(policy: string): string[] {
  return policy.split('; ');
}

/** ポリシーからディレクティブの名前だけを、並び順のまま取り出す */
function directiveNames(policy: string): string[] {
  return directives(policy).map((directive) => directive.split(' ')[0]);
}

describe('buildCsp: 画面', () => {
  it('画面共通のポリシーの全文', () => {
    expect(directives(buildCsp(PAGE, production))).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline'",
      `style-src-elem 'self' 'nonce-${NONCE}'`,
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' blob:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "frame-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
  });

  it('アクセス解析を許すと script-src・img-src・connect-src だけが変わる', () => {
    expect(directives(buildCsp(PAGE_WITH_ANALYTICS, production))).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic' https://www.googletagmanager.com`,
      "style-src 'self' 'unsafe-inline'",
      `style-src-elem 'self' 'nonce-${NONCE}'`,
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' blob: https://www.googletagmanager.com https://*.google-analytics.com",
      "font-src 'self'",
      "connect-src 'self' https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com",
      "object-src 'none'",
      "frame-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
  });

  // Next は script-src で始まる最初のディレクティブからだけ nonce を読む
  it.each([
    ['共通・本番', PAGE, production],
    ['共通・開発', PAGE, development],
    ['アクセス解析あり・本番', PAGE_WITH_ANALYTICS, production],
    ['アクセス解析あり・開発', PAGE_WITH_ANALYTICS, development],
  ])('script-src は script-src-* と style-src-* より前にあり、nonce を持つ（%s）', (_label, target, options) => {
    const policy = buildCsp(target, options);
    const names = directiveNames(policy);
    const scriptSrc = names.indexOf('script-src');
    expect(names.findIndex((name) => name.startsWith('script-src'))).toBe(scriptSrc);
    expect(scriptSrc).toBeLessThan(names.findIndex((name) => name.startsWith('style-src')));
    expect(directives(policy)[scriptSrc]).toContain(`'nonce-${NONCE}'`);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('buildCsp: 開発時の緩和', () => {
  it.each([
    ['共通', PAGE],
    ['アクセス解析あり', PAGE_WITH_ANALYTICS],
  ])("script-src に 'unsafe-eval' を足し、style-src-elem の nonce を 'unsafe-inline' に替えるだけ（%s）", (_label, target) => {
    const before = directives(buildCsp(target, production));
    const after = directives(buildCsp(target, development));
    expect(after).toEqual(
      before.map((directive) => {
        if (directive.startsWith('script-src ')) return `${directive} 'unsafe-eval'`;
        if (directive.startsWith('style-src-elem ')) return "style-src-elem 'self' 'unsafe-inline'";
        return directive;
      }),
    );
  });
});

describe('buildCsp: 画面以外', () => {
  it('全文。開発でも変わらず、nonce を含まない', () => {
    expect(buildCsp(NON_DOCUMENT_TARGET, production)).toBe(NON_DOCUMENT_POLICY);
    expect(buildCsp(NON_DOCUMENT_TARGET, development)).toBe(NON_DOCUMENT_POLICY);
  });
});

describe('resolveCspTarget', () => {
  it.each(['/api/health', '/api/chat', '/api/maps/areas/a.png', '/icon.svg', '/apple-icon.png'])(
    '画面以外: %s',
    (pathname) => {
      expect(resolveCspTarget(pathname, false)).toEqual({ kind: 'non-document' });
      expect(resolveCspTarget(pathname, true)).toEqual({ kind: 'non-document' });
    },
  );

  it('アクセス解析が有効なら、/ にだけ許す', () => {
    expect(resolveCspTarget('/', true)).toEqual(PAGE_WITH_ANALYTICS);
  });

  it.each(['/privacy', '/admin', '/g/anchor-1', '/auth/denied', '//', '/index', '/api', '/apiary', '/icon.svg/x'])(
    'アクセス解析が有効でも、/ 以外の画面には許さない: %s',
    (pathname) => {
      expect(resolveCspTarget(pathname, true)).toEqual(PAGE);
    },
  );

  it.each(['/', '/privacy', '/admin'])('アクセス解析が無効なら、どの画面にも許さない: %s', (pathname) => {
    expect(resolveCspTarget(pathname, false)).toEqual(PAGE);
  });
});

describe('cspHeaderName', () => {
  it('モードごとのヘッダー名', () => {
    expect(cspHeaderName('report-only')).toBe('Content-Security-Policy-Report-Only');
    expect(cspHeaderName('enforce')).toBe('Content-Security-Policy');
  });

  // モードがうっかり変わると、違反を止めなくなっても気付けないので、値を固定する
  it('今は実際に止めるモードにしている', () => {
    expect(CSP_MODE).toBe('enforce');
  });
});
