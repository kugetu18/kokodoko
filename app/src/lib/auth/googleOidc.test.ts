import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetJwksCacheForTest,
  buildAuthorizationUrl,
  exchangeCode,
  GOOGLE_JWKS_URI,
  GOOGLE_TOKEN_ENDPOINT,
  OidcError,
  verifyIdToken,
  type OidcErrorCode,
} from './googleOidc';
import {
  createSigningKey,
  idTokenClaims,
  signIdToken,
  stubGoogleFetch,
  TEST_CLIENT_ID,
  TEST_CLIENT_SECRET,
  testConfig,
} from './testing';

const NOW = 1_800_000_000;
const NONCE = 'nonce-value-1';
const config = testConfig();
// RSA 鍵の生成は重いので、ファイル全体で使い回す
const KEY = createSigningKey('kid-1');
const OTHER_KEY = createSigningKey('kid-2');

function verify(token: string, now = NOW) {
  return verifyIdToken(token, { clientId: TEST_CLIENT_ID, nonce: NONCE }, now);
}

// テストどうしで JWKS のキャッシュを共有しない
beforeEach(() => {
  __resetJwksCacheForTest();
});

describe('buildAuthorizationUrl', () => {
  it('Google の認可エンドポイントに必要なパラメーターを付ける', () => {
    const url = new URL(buildAuthorizationUrl(config, { state: 's', nonce: 'n', codeChallenge: 'c' }));
    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: TEST_CLIENT_ID,
      redirect_uri: 'https://app.example.com/auth/callback',
      response_type: 'code',
      scope: 'openid email',
      state: 's',
      nonce: 'n',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
  });
});

describe('exchangeCode', () => {
  it('コードと PKCE の verifier を送り、id_token だけを返す', async () => {
    const stub = stubGoogleFetch({ token: 'id-token-1' });
    await expect(exchangeCode(config, 'code-1', 'verifier-1')).resolves.toBe('id-token-1');

    const [url, init] = stub.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(stub.tokenBodies()[0])).toEqual({
      code: 'code-1',
      client_id: TEST_CLIENT_ID,
      client_secret: TEST_CLIENT_SECRET,
      redirect_uri: 'https://app.example.com/auth/callback',
      grant_type: 'authorization_code',
      code_verifier: 'verifier-1',
    });
  });

  it('通信の失敗（時間切れを含む）は token_request_failed', async () => {
    stubGoogleFetch({ token: () => Promise.reject(new DOMException('timeout', 'TimeoutError')) });
    await expect(exchangeCode(config, 'c', 'v')).rejects.toMatchObject({ name: 'OidcError', code: 'token_request_failed' });
  });

  it('2xx 以外は token_request_failed（エラー本文はメッセージに入れない）', async () => {
    stubGoogleFetch({
      token: () => Response.json({ error: 'invalid_grant', error_description: 'secret detail' }, { status: 400 }),
    });
    const error = await exchangeCode(config, 'c', 'v').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OidcError);
    expect(error).toMatchObject({ code: 'token_request_failed', message: 'oidc: token_request_failed' });
  });

  it.each([
    ['JSON でない', () => new Response('not json')],
    ['id_token が無い', () => Response.json({ access_token: 'x' })],
    ['id_token が空', () => Response.json({ id_token: '' })],
    ['本文が null', () => Response.json(null)],
  ])('応答の形が不正なら token_response_invalid: %s', async (_label, token) => {
    stubGoogleFetch({ token });
    await expect(exchangeCode(config, 'c', 'v')).rejects.toMatchObject({ name: 'OidcError', code: 'token_response_invalid' });
  });
});

describe('verifyIdToken: 成功', () => {
  it('正しいトークンはクレームを返す', async () => {
    stubGoogleFetch({ jwks: [KEY.jwk] });
    const claims = await verify(signIdToken(KEY, idTokenClaims(NONCE, NOW)));
    expect(claims).toMatchObject({ email: 'admin@example.com', email_verified: true });
  });

  it('iss は accounts.google.com（scheme なし）も受け付ける', async () => {
    stubGoogleFetch({ jwks: [KEY.jwk] });
    await expect(
      verify(signIdToken(KEY, idTokenClaims(NONCE, NOW, { iss: 'accounts.google.com' }))),
    ).resolves.toBeDefined();
  });

  it('境界: exp が now-59、iat が now+60 なら通る', async () => {
    stubGoogleFetch({ jwks: [KEY.jwk] });
    await expect(
      verify(signIdToken(KEY, idTokenClaims(NONCE, NOW, { exp: NOW - 59, iat: NOW + 60 }))),
    ).resolves.toBeDefined();
  });
});

describe('verifyIdToken: 拒否', () => {
  // 拒否の検証はどれも正しい鍵の JWKS を返す Google を相手にする
  beforeEach(() => {
    stubGoogleFetch({ jwks: [KEY.jwk] });
  });

  it.each<[string, Record<string, unknown>, OidcErrorCode]>([
    ['iss が違う', { iss: 'https://evil.example' }, 'id_token_iss'],
    ['iss が http', { iss: 'http://accounts.google.com' }, 'id_token_iss'],
    ['iss が無い', { iss: undefined }, 'id_token_iss'],
    ['aud が違う', { aud: 'other-client' }, 'id_token_aud'],
    ['aud が配列（自分を含んでも拒否）', { aud: [TEST_CLIENT_ID] }, 'id_token_aud'],
    ['exp が now-60（許容の外）', { exp: NOW - 60 }, 'id_token_expired'],
    ['exp が無い', { exp: undefined }, 'id_token_expired'],
    ['exp が文字列', { exp: String(NOW + 100) }, 'id_token_expired'],
    ['iat が now+61', { iat: NOW + 61 }, 'id_token_iat'],
    ['iat が無い', { iat: undefined }, 'id_token_iat'],
    ['nonce が違う', { nonce: 'other-nonce' }, 'id_token_nonce'],
    ['nonce が無い', { nonce: undefined }, 'id_token_nonce'],
  ])('%s', async (_label, overrides, code) => {
    await expect(verify(signIdToken(KEY, idTokenClaims(NONCE, NOW, overrides)))).rejects.toMatchObject({ name: 'OidcError', code: code });
  });

  it.each([['HS256'], ['none'], ['RS512'], ['rs256']])('alg が %s なら JWKS を取りに行かずに拒否', async (alg) => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk] });
    await expect(verify(signIdToken(KEY, idTokenClaims(NONCE, NOW), { alg }))).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_alg' });
    expect(stub.jwksCalls()).toBe(0);
  });

  it('別の鍵で署名したもの（kid だけ合わせた）は id_token_signature', async () => {
    const forged = signIdToken({ ...OTHER_KEY, kid: KEY.kid }, idTokenClaims(NONCE, NOW));
    await expect(verify(forged)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_signature' });
  });

  it('payload を書き換えたものは id_token_signature', async () => {
    const [head, , sig] = signIdToken(KEY, idTokenClaims(NONCE, NOW)).split('.');
    const body = Buffer.from(JSON.stringify(idTokenClaims(NONCE, NOW, { email: 'other@example.com' }))).toString(
      'base64url',
    );
    await expect(verify(`${head}.${body}.${sig}`)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_signature' });
  });

  it.each([
    ['区切りが足りない', 'a.b'],
    ['ヘッダーが base64url でない', 'a+b.e30.AAAA'],
    ['ヘッダーが JSON でない', `${Buffer.from('nope').toString('base64url')}.e30.AAAA`],
    ['ヘッダーが配列', `${Buffer.from('[1]').toString('base64url')}.e30.AAAA`],
  ])('形が不正なら id_token_malformed: %s', async (_label, token) => {
    await expect(verify(token)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_malformed' });
  });

  it('kid が無い・署名が base64url でないものは id_token_malformed', async () => {
    await expect(verify(signIdToken(KEY, idTokenClaims(NONCE, NOW), { kid: undefined }))).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_malformed' });
    const [head, body] = signIdToken(KEY, idTokenClaims(NONCE, NOW)).split('.');
    await expect(verify(`${head}.${body}.a+b`)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_malformed' });
  });
});

describe('verifyIdToken: JWKS のキャッシュ', () => {
  const token = (key = KEY, now = NOW) => signIdToken(key, idTokenClaims(NONCE, now));

  it('max-age の間はキャッシュを使い、切れたら取り直す', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk], jwksCacheControl: 'public, max-age=120, must-revalidate' });
    await verify(token());
    await verify(token(KEY, NOW + 119), NOW + 119);
    expect(stub.jwksCalls()).toBe(1);
    await verify(token(KEY, NOW + 120), NOW + 120);
    expect(stub.jwksCalls()).toBe(2);
  });

  it('max-age が無ければ 5 分保持する', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk], jwksCacheControl: null });
    await verify(token());
    await verify(token(KEY, NOW + 299), NOW + 299);
    expect(stub.jwksCalls()).toBe(1);
    await verify(token(KEY, NOW + 300), NOW + 300);
    expect(stub.jwksCalls()).toBe(2);
  });

  it('知らない kid は 1 回だけ取り直す（鍵の入れ替わり）', async () => {
    let keys = [KEY.jwk];
    const stub = stubGoogleFetch({ jwks: () => Response.json({ keys }) });
    await verify(token(), NOW);
    keys = [KEY.jwk, OTHER_KEY.jwk];
    // 直前の取得から 60 秒たっていれば取り直して見つける
    await expect(verify(token(OTHER_KEY, NOW + 60), NOW + 60)).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(2);
  });

  it('知らない kid でも、直前の取得から 60 秒以内なら取り直さない', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk] });
    await verify(token(), NOW);
    await expect(verify(token(OTHER_KEY, NOW + 59), NOW + 59)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
    await expect(verify(token(OTHER_KEY, NOW + 59), NOW + 59)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
    expect(stub.jwksCalls()).toBe(1);
  });

  it('取り直しても見つからなければ id_token_unknown_kid', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk] });
    await verify(token(), NOW);
    await expect(verify(token(OTHER_KEY, NOW + 61), NOW + 61)).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
    expect(stub.jwksCalls()).toBe(2);
    // 初回（キャッシュなし）で見つからない場合も同じ
    __resetJwksCacheForTest();
    await expect(verify(token(OTHER_KEY))).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
  });

  it('取得の失敗は jwks_fetch_failed で、キャッシュを壊さない', async () => {
    let fail = false;
    const stub = stubGoogleFetch({
      jwks: () => (fail ? new Response('err', { status: 500 }) : Response.json({ keys: [KEY.jwk] })),
      jwksCacheControl: 'max-age=100',
    });
    await verify(token(), NOW);
    fail = true;
    // 知らない kid で取り直しに失敗しても、既存の鍵は使い続けられる
    await expect(verify(token(OTHER_KEY, NOW + 61), NOW + 61)).rejects.toMatchObject({ name: 'OidcError', code: 'jwks_fetch_failed' });
    await expect(verify(token(KEY, NOW + 62), NOW + 62)).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(2);
  });

  it('通信の例外も jwks_fetch_failed', async () => {
    stubGoogleFetch({ jwks: () => Promise.reject(new TypeError('network')) });
    await expect(verify(token())).rejects.toMatchObject({ name: 'OidcError', code: 'jwks_fetch_failed' });
  });

  it('使えない鍵（RSA 以外・別の alg・暗号化用・壊れた値・kid なし）は読み飛ばす', async () => {
    const stub = stubGoogleFetch({
      jwks: () =>
        Response.json({
          keys: [
            null,
            { ...OTHER_KEY.jwk, kid: 'ec', kty: 'EC' },
            { ...OTHER_KEY.jwk, kid: 'rs512', alg: 'RS512' },
            { ...OTHER_KEY.jwk, kid: 'enc', use: 'enc' },
            { kid: 'broken', kty: 'RSA' },
            { ...OTHER_KEY.jwk, kid: undefined },
            KEY.jwk,
          ],
        }),
    });
    await expect(verify(token())).resolves.toBeDefined();
    for (const kid of ['ec', 'rs512', 'enc', 'broken']) {
      __resetJwksCacheForTest();
      await expect(verify(signIdToken(OTHER_KEY, idTokenClaims(NONCE, NOW), { kid }))).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
    }
    expect(stub.fetch).toHaveBeenCalledWith(GOOGLE_JWKS_URI, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it.each([
    ['keys が配列でない', { keys: 'x' }],
    ['本文が null', null],
  ])('%s なら鍵なしとして扱う', async (_label, body) => {
    stubGoogleFetch({ jwks: () => Response.json(body) });
    await expect(verify(token())).rejects.toMatchObject({ name: 'OidcError', code: 'id_token_unknown_kid' });
  });

  it('Cache-Control に max-age が無ければ 5 分保持する', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk], jwksCacheControl: 'no-cache' });
    await verify(token());
    await verify(token(KEY, NOW + 299), NOW + 299);
    expect(stub.jwksCalls()).toBe(1);
  });

  it('既定の now は現在時刻', async () => {
    stubGoogleFetch({ jwks: [KEY.jwk] });
    const now = Math.floor(Date.now() / 1000);
    await expect(
      verifyIdToken(token(KEY, now), { clientId: TEST_CLIENT_ID, nonce: NONCE }),
    ).resolves.toBeDefined();
  });
});

describe('verifyIdToken: JWKS の取得の失敗と共有', () => {
  const token = (key = KEY, now = NOW) => signIdToken(key, idTokenClaims(NONCE, now));
  const FAILED = { name: 'OidcError', code: 'jwks_fetch_failed' };

  /** 呼ぶたびに fail の値で失敗・成功を切り替える JWKS（max-age は 100 秒） */
  function switchableJwks() {
    const state = { fail: false };
    const stub = stubGoogleFetch({
      jwks: () =>
        state.fail
          ? new Response('err', { status: 500 })
          : Response.json({ keys: [KEY.jwk] }, { headers: { 'Cache-Control': 'max-age=100' } }),
    });
    return { state, stub };
  }

  it('キャッシュが空で取得に失敗したら、60 秒間は取りに行かずに jwks_fetch_failed', async () => {
    const { state, stub } = switchableJwks();
    state.fail = true;
    await expect(verify(token())).rejects.toMatchObject(FAILED);
    state.fail = false;
    await expect(verify(token(KEY, NOW + 59), NOW + 59)).rejects.toMatchObject(FAILED);
    expect(stub.jwksCalls()).toBe(1);
    // 60 秒たてば取り直し、成功すれば使える
    await expect(verify(token(KEY, NOW + 60), NOW + 60)).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(2);
  });

  it('期限切れのキャッシュで取り直しに失敗したら、60 秒間は古い鍵も使わずに jwks_fetch_failed', async () => {
    const { state, stub } = switchableJwks();
    await verify(token());
    state.fail = true;
    // キャッシュは NOW+100 で切れる
    await expect(verify(token(KEY, NOW + 100), NOW + 100)).rejects.toMatchObject(FAILED);
    state.fail = false;
    await expect(verify(token(KEY, NOW + 159), NOW + 159)).rejects.toMatchObject(FAILED);
    expect(stub.jwksCalls()).toBe(2);
    await expect(verify(token(KEY, NOW + 160), NOW + 160)).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(3);
  });

  it('有効なキャッシュでも、失敗から 60 秒間は知らない kid を jwks_fetch_failed にする（取りに行かない）', async () => {
    const { state, stub } = switchableJwks();
    await verify(token());
    state.fail = true;
    await expect(verify(token(OTHER_KEY, NOW + 61), NOW + 61)).rejects.toMatchObject(FAILED);
    await expect(verify(token(OTHER_KEY, NOW + 62), NOW + 62)).rejects.toMatchObject(FAILED);
    expect(stub.jwksCalls()).toBe(2);
  });

  it('キャッシュが空のとき、同時に来た 2 つの検証は 1 回の取得を共有する', async () => {
    const stub = stubGoogleFetch({ jwks: [KEY.jwk] });
    const results = await Promise.all([verify(token()), verify(token())]);
    expect(results).toHaveLength(2);
    expect(stub.jwksCalls()).toBe(1);
  });

  it('共有した取得が失敗したら両方とも失敗し、60 秒後の要求は成功できる', async () => {
    const { state, stub } = switchableJwks();
    state.fail = true;
    const settled = await Promise.allSettled([verify(token()), verify(token())]);
    expect(settled.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    for (const r of settled) expect((r as PromiseRejectedResult).reason).toMatchObject(FAILED);
    expect(stub.jwksCalls()).toBe(1);
    state.fail = false;
    await expect(verify(token(KEY, NOW + 60), NOW + 60)).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(2);
  });

  it('リセットで失敗の記録も消え、すぐに取り直す', async () => {
    const { state, stub } = switchableJwks();
    state.fail = true;
    await expect(verify(token())).rejects.toMatchObject(FAILED);
    __resetJwksCacheForTest();
    state.fail = false;
    await expect(verify(token())).resolves.toBeDefined();
    expect(stub.jwksCalls()).toBe(2);
  });
});

describe('__resetJwksCacheForTest', () => {
  it('本番では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __resetJwksCacheForTest()).toThrow('must not be called in production');
  });
});
