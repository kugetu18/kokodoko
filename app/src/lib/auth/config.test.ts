import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_ENV_NAMES,
  isValidAppOrigin,
  normalizeEmail,
  parseAllowedEmails,
  readAuthConfigState,
  resolveAuthGate,
  type AuthEnvName,
} from './config';
import { authEnv, clearAuthEnv, stubAuthEnv, TEST_EMAIL, TEST_SESSION_SECRET } from './testing';

// ホストの env に依存しないよう、毎回 5 つとも未設定から始める
beforeEach(() => {
  clearAuthEnv();
});

describe('normalizeEmail / parseAllowedEmails', () => {
  it('前後の空白を除いて小文字にする。ドットや + は変えない', () => {
    expect(normalizeEmail('  Admin.User+x@Example.COM \n')).toBe('admin.user+x@example.com');
  });

  it('カンマで分け、正規化し、空の要素を除く', () => {
    expect(parseAllowedEmails(' A@Example.com ,, b@example.com ,\t, ')).toEqual(['a@example.com', 'b@example.com']);
    expect(parseAllowedEmails(' , ,')).toEqual([]);
  });
});

describe('isValidAppOrigin', () => {
  it.each([
    'https://app.example.com',
    'https://app.example.com:8443',
    'http://localhost:3000',
    'http://localhost',
    'http://127.0.0.1:8080',
    'http://[::1]:3000',
  ])('正しい: %s', (value) => {
    expect(isValidAppOrigin(value)).toBe(true);
  });

  it.each([
    'https://app.example.com/',
    'https://app.example.com/admin',
    'https://app.example.com?x=1',
    'http://app.example.com',
    'http://localhost.example.com',
    'ftp://localhost',
    'app.example.com',
    'not a url',
    'HTTPS://APP.EXAMPLE.COM',
  ])('不正: %s', (value) => {
    expect(isValidAppOrigin(value)).toBe(false);
  });
});

describe('readAuthConfigState', () => {
  it('5 つとも未設定なら unset（空白だけも未設定）', () => {
    expect(readAuthConfigState()).toEqual({ state: 'unset' });
    stubAuthEnv({ APP_ORIGIN: '   ' });
    expect(readAuthConfigState()).toEqual({ state: 'unset' });
  });

  it('揃っていれば configured。値は trim し、許可リストは正規化する', () => {
    stubAuthEnv(authEnv({ ADMIN_OAUTH_CLIENT_ID: ' client-1\n', ADMIN_SESSION_SECRET: `${TEST_SESSION_SECRET}\n` }));
    const current = readAuthConfigState();
    expect(current).toEqual({
      state: 'configured',
      config: {
        clientId: 'client-1',
        clientSecret: 'test-client-secret',
        sessionSecret: TEST_SESSION_SECRET,
        allowedEmails: [TEST_EMAIL, 'other@example.com'],
        appOrigin: 'https://app.example.com',
        secureCookies: true,
      },
    });
  });

  it('http のループバックでは secureCookies が false', () => {
    stubAuthEnv(authEnv({ APP_ORIGIN: 'http://localhost:3000' }));
    const current = readAuthConfigState();
    expect(current.state === 'configured' && current.config.secureCookies).toBe(false);
  });

  it.each(AUTH_ENV_NAMES)('%s だけ欠けていれば invalid（missing に名前だけ）', (name) => {
    stubAuthEnv(authEnv({ [name]: '' }));
    expect(readAuthConfigState()).toEqual({ state: 'invalid', missing: [name], invalid: [] });
  });

  it.each<[string, AuthEnvName, string]>([
    ['署名鍵が 31 文字', 'ADMIN_SESSION_SECRET', 'x'.repeat(31)],
    ['許可リストが空の要素だけ', 'ADMIN_ALLOWED_EMAILS', ' , ,'],
    ['APP_ORIGIN の末尾スラッシュ', 'APP_ORIGIN', 'https://app.example.com/'],
    ['APP_ORIGIN が外部ホストの http', 'APP_ORIGIN', 'http://app.example.com'],
  ])('%s なら invalid', (_label, name, value) => {
    stubAuthEnv(authEnv({ [name]: value }));
    expect(readAuthConfigState()).toEqual({ state: 'invalid', missing: [], invalid: [name] });
  });

  it('署名鍵は 32 文字ちょうどで有効', () => {
    stubAuthEnv(authEnv({ ADMIN_SESSION_SECRET: 'x'.repeat(32) }));
    expect(readAuthConfigState().state).toBe('configured');
  });

  it('欠けと不正が混ざれば両方の名前を返す。値はどこにも含めない', () => {
    stubAuthEnv({ APP_ORIGIN: 'https://app.example.com/path', ADMIN_SESSION_SECRET: 'short-secret-value' });
    const current = readAuthConfigState();
    expect(current).toEqual({
      state: 'invalid',
      missing: ['ADMIN_OAUTH_CLIENT_ID', 'ADMIN_OAUTH_CLIENT_SECRET', 'ADMIN_ALLOWED_EMAILS'],
      invalid: ['ADMIN_SESSION_SECRET', 'APP_ORIGIN'],
    });
    expect(JSON.stringify(current)).not.toContain('short-secret-value');
  });
});

describe('resolveAuthGate', () => {
  // 設定の状態 × 環境の表
  it.each([
    ['unset', 'production', 'unavailable'],
    ['unset', 'development', 'disabled'],
    ['unset', 'test', 'disabled'],
    ['partial', 'production', 'unavailable'],
    ['partial', 'development', 'unavailable'],
    ['partial', 'test', 'unavailable'],
    ['invalid', 'production', 'unavailable'],
    ['invalid', 'development', 'unavailable'],
    ['configured', 'production', 'configured'],
    ['configured', 'development', 'configured'],
  ])('%s × %s → %s', (setting, nodeEnv, expected) => {
    if (setting === 'partial') stubAuthEnv({ ADMIN_OAUTH_CLIENT_ID: 'client-1' });
    if (setting === 'invalid') stubAuthEnv(authEnv({ APP_ORIGIN: 'https://app.example.com/' }));
    if (setting === 'configured') stubAuthEnv(authEnv());
    vi.stubEnv('NODE_ENV', nodeEnv);
    expect(resolveAuthGate().kind).toBe(expected);
  });

  it('本番で未設定なら 5 つすべてを missing として返す', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(resolveAuthGate()).toEqual({ kind: 'unavailable', missing: [...AUTH_ENV_NAMES], invalid: [] });
  });

  it('http の localhost は本番でも configured（CI とローカルの Docker のため）', () => {
    vi.stubEnv('NODE_ENV', 'production');
    stubAuthEnv(authEnv({ APP_ORIGIN: 'http://127.0.0.1:8080' }));
    expect(resolveAuthGate().kind).toBe('configured');
  });
});
