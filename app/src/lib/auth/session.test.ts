import { describe, expect, it } from 'vitest';
import { createTransaction, encodeTransaction } from './oauthTransaction';
import {
  authCookieAttributes,
  createSessionValue,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieName,
  verifySessionValue,
} from './session';
import { signValue } from './signedValue';
import { TEST_EMAIL, TEST_SESSION_SECRET, testConfig } from './testing';

const NOW = 1_800_000_000;
const config = testConfig();

/** 任意の payload でセッションの値を作る（寿命や形の不正を作るため） */
function forgeSession(payload: Record<string, unknown>, secret = TEST_SESSION_SECRET): string {
  return signValue('session.v1.', payload, secret);
}

describe('sessionCookieName / authCookieAttributes', () => {
  it('https なら __Host- 付きで Secure、http なら接頭辞なしで Secure なし', () => {
    expect(sessionCookieName(config)).toBe('__Host-kokodoko_session');
    expect(authCookieAttributes(config, 10)).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: true,
      maxAge: 10,
    });
    const http = testConfig({ appOrigin: 'http://localhost:3000', secureCookies: false });
    expect(sessionCookieName(http)).toBe('kokodoko_session');
    expect(authCookieAttributes(http, 0).secure).toBe(false);
  });
});

describe('createSessionValue / verifySessionValue', () => {
  it('発行した値は検証を通り、メールアドレスを返す', () => {
    const value = createSessionValue(TEST_EMAIL, config, NOW);
    expect(verifySessionValue(value, config, NOW)).toEqual({ email: TEST_EMAIL });
    // 期限の 1 秒前まで有効
    expect(verifySessionValue(value, config, NOW + SESSION_MAX_AGE_SECONDS - 1)).toEqual({ email: TEST_EMAIL });
  });

  it('寿命は 12 時間で、exp ちょうどで無効（延長しない）', () => {
    const value = createSessionValue(TEST_EMAIL, config, NOW);
    expect(verifySessionValue(value, config, NOW + SESSION_MAX_AGE_SECONDS)).toBeNull();
  });

  it('未設定・空は null', () => {
    expect(verifySessionValue(undefined, config, NOW)).toBeNull();
    expect(verifySessionValue('', config, NOW)).toBeNull();
  });

  it('改ざん（payload の書き換え・別の鍵）は null', () => {
    const value = createSessionValue(TEST_EMAIL, config, NOW);
    const [v, , signature] = value.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ v: 1, email: 'other@example.com', iat: NOW, exp: NOW + 100 }),
    ).toString('base64url');
    expect(verifySessionValue(`${v}.${forgedPayload}.${signature}`, config, NOW)).toBeNull();
    expect(
      verifySessionValue(forgeSession({ v: 1, email: TEST_EMAIL, iat: NOW, exp: NOW + 100 }, 'x'.repeat(40)), config, NOW),
    ).toBeNull();
  });

  it('トランザクション Cookie の値はセッションとして通らない', () => {
    const tx = encodeTransaction(createTransaction('/admin', NOW), config);
    expect(verifySessionValue(tx, config, NOW)).toBeNull();
  });

  it('許可リストから外したメールアドレスは、その時点で無効', () => {
    const value = createSessionValue(TEST_EMAIL, config, NOW);
    expect(verifySessionValue(value, testConfig({ allowedEmails: ['other@example.com'] }), NOW)).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['v が 2', { v: 2, email: TEST_EMAIL, iat: NOW, exp: NOW + 100 }],
    ['v が文字列', { v: '1', email: TEST_EMAIL, iat: NOW, exp: NOW + 100 }],
    ['email が無い', { v: 1, iat: NOW, exp: NOW + 100 }],
    ['exp が NaN 相当（null）', { v: 1, email: TEST_EMAIL, iat: NOW, exp: null }],
    ['exp が小数', { v: 1, email: TEST_EMAIL, iat: NOW, exp: NOW + 100.5 }],
    ['iat が無い', { v: 1, email: TEST_EMAIL, exp: NOW + 100 }],
    ['exp が過去', { v: 1, email: TEST_EMAIL, iat: NOW - 200, exp: NOW - 1 }],
    ['iat が 61 秒先', { v: 1, email: TEST_EMAIL, iat: NOW + 61, exp: NOW + 100 }],
    ['寿命が 12 時間 + 1 秒', { v: 1, email: TEST_EMAIL, iat: NOW, exp: NOW + SESSION_MAX_AGE_SECONDS + 1 }],
  ])('不正な payload は null: %s', (_label, payload) => {
    expect(verifySessionValue(forgeSession(payload), config, NOW)).toBeNull();
  });

  it('配列や文字列の payload は null', () => {
    expect(verifySessionValue(forgeSession([1, 2] as unknown as Record<string, unknown>), config, NOW)).toBeNull();
    expect(verifySessionValue(signValue('session.v1.', 'text', TEST_SESSION_SECRET), config, NOW)).toBeNull();
  });

  it('境界: iat が 60 秒先・寿命がちょうど 12 時間なら有効', () => {
    expect(
      verifySessionValue(forgeSession({ v: 1, email: TEST_EMAIL, iat: NOW + 60, exp: NOW + 100 }), config, NOW),
    ).toEqual({ email: TEST_EMAIL });
    expect(
      verifySessionValue(
        forgeSession({ v: 1, email: TEST_EMAIL, iat: NOW - 10, exp: NOW - 10 + SESSION_MAX_AGE_SECONDS }),
        config,
        NOW,
      ),
    ).toEqual({ email: TEST_EMAIL });
  });
});
