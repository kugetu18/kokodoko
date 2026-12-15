import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  codeChallengeOf,
  createTransaction,
  decodeTransaction,
  DEFAULT_RETURN_TO,
  encodeTransaction,
  sanitizeReturnTo,
  TRANSACTION_MAX_AGE_SECONDS,
  transactionCookieName,
} from './oauthTransaction';
import { createSessionValue } from './session';
import { signValue } from './signedValue';
import { TEST_EMAIL, TEST_ORIGIN, TEST_SESSION_SECRET, testConfig } from './testing';

const NOW = 1_800_000_000;
const config = testConfig();

describe('transactionCookieName', () => {
  it('https なら __Host- 付き、http なら接頭辞なし', () => {
    expect(transactionCookieName(config)).toBe('__Host-kokodoko_oauth');
    expect(transactionCookieName(testConfig({ secureCookies: false }))).toBe('kokodoko_oauth');
  });
});

describe('createTransaction', () => {
  it('state・nonce・code_verifier は 32 バイトの乱数の base64url で、毎回違う', () => {
    const a = createTransaction('/admin', NOW);
    const b = createTransaction('/admin', NOW);
    for (const value of [a.state, a.nonce, a.codeVerifier]) {
      expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(value, 'base64url')).toHaveLength(32);
    }
    expect(new Set([a.state, a.nonce, a.codeVerifier, b.state, b.nonce, b.codeVerifier]).size).toBe(6);
    expect(a.exp).toBe(NOW + TRANSACTION_MAX_AGE_SECONDS);
    expect(a.returnTo).toBe('/admin');
  });

  it('既定の now は現在時刻', () => {
    const tx = createTransaction('/admin');
    expect(Math.abs(tx.exp - TRANSACTION_MAX_AGE_SECONDS - Date.now() / 1000)).toBeLessThan(5);
  });
});

describe('codeChallengeOf', () => {
  it('S256: SHA-256 の base64url', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(codeChallengeOf(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(codeChallengeOf(verifier)).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'));
  });
});

describe('encodeTransaction / decodeTransaction', () => {
  it('往復して同じ値に戻る。期限の 1 秒前まで有効', () => {
    const tx = createTransaction('/admin/areas', NOW);
    const value = encodeTransaction(tx, config);
    expect(decodeTransaction(value, config, NOW)).toEqual(tx);
    expect(decodeTransaction(value, config, NOW + TRANSACTION_MAX_AGE_SECONDS - 1)).toEqual(tx);
  });

  it('期限ちょうどで無効', () => {
    const value = encodeTransaction(createTransaction('/admin', NOW), config);
    expect(decodeTransaction(value, config, NOW + TRANSACTION_MAX_AGE_SECONDS)).toBeNull();
  });

  it('未設定・空・改ざん・別の鍵は null', () => {
    const value = encodeTransaction(createTransaction('/admin', NOW), config);
    expect(decodeTransaction(undefined, config, NOW)).toBeNull();
    expect(decodeTransaction('', config, NOW)).toBeNull();
    expect(decodeTransaction(`${value}x`, config, NOW)).toBeNull();
    expect(decodeTransaction(value, testConfig({ sessionSecret: 'y'.repeat(40) }), NOW)).toBeNull();
  });

  it('セッション Cookie の値はトランザクションとして通らない', () => {
    expect(decodeTransaction(createSessionValue(TEST_EMAIL, config, NOW), config, NOW)).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['v が 2', { v: 2 }],
    ['state が数値', { state: 1 }],
    ['nonce が無い', { nonce: undefined }],
    ['codeVerifier が null', { codeVerifier: null }],
    ['returnTo が配列', { returnTo: ['/admin'] }],
    ['exp が文字列', { exp: String(NOW + 100) }],
  ])('形が不正なら null: %s', (_label, overrides) => {
    const payload = { ...createTransaction('/admin', NOW), ...overrides };
    expect(decodeTransaction(signValue('oauth-tx.v1.', payload, TEST_SESSION_SECRET), config, NOW)).toBeNull();
  });

  it('JSON がオブジェクトでなければ null', () => {
    expect(decodeTransaction(signValue('oauth-tx.v1.', null, TEST_SESSION_SECRET), config, NOW)).toBeNull();
  });
});

describe('sanitizeReturnTo', () => {
  it.each([
    ['/admin', '/admin'],
    ['/admin/areas/a-1?tab=map', '/admin/areas/a-1?tab=map'],
    ['/', '/'],
    ['/admin#frag', '/admin'],
    ['/admin/../api/areas', '/api/areas'],
    ['/authx', '/authx'],
    [`/${'a'.repeat(511)}`, `/${'a'.repeat(511)}`],
  ])('受け付ける: %s → %s', (raw, expected) => {
    expect(sanitizeReturnTo(raw, TEST_ORIGIN)).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['空', ''],
    ['絶対 URL', 'https://evil.example/admin'],
    ['相対（/ で始まらない）', 'admin'],
    ['プロトコル相対', '//evil.example/admin'],
    ['バックスラッシュ', '/\\evil.example/admin'],
    ['/auth 配下', '/auth/login'],
    ['/auth そのもの', '/auth'],
    ['/auth/callback', '/auth/callback?code=x'],
    ['正規化すると /auth 配下', '/admin/../auth/login'],
    ['エンコードした ..', '/admin/%2e%2e/auth/login'],
    ['513 文字', `/${'a'.repeat(512)}`],
    ['javascript:', 'javascript:alert(1)'],
    ['タブを挟んだプロトコル相対', '/\t/evil.example'],
    ['タブを挟んで読めなくなる', '/\t/'],
    ['タブを挟んで読めなくなる（角括弧）', '/\t/['],
    ['改行を挟んだプロトコル相対', '/\n/evil.example'],
    ['正規化すると // で始まる', '/.//evil.example'],
  ])('既定の /admin にする: %s', (_label, raw) => {
    expect(sanitizeReturnTo(raw, TEST_ORIGIN)).toBe(DEFAULT_RETURN_TO);
  });
});
