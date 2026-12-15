/**
 * Google の OpenID Connect（認可コードフロー + PKCE）を外部ライブラリなしで扱う。
 *
 *   - buildAuthorizationUrl: Google の同意画面への URL
 *   - exchangeCode:          認可コードを ID トークンに交換する（アクセストークンは使わず、保存もしない）
 *   - verifyIdToken:         ID トークンの署名とクレームを検証する
 *
 * 失敗はすべて OidcError（code は固定の理由コード）で投げる。Google が返したエラー文や
 * トークンそのものは code にもメッセージにも入れない（ログに出さないため）。
 */
import crypto from 'node:crypto';
import type { AuthConfig } from './config';
import { constantTimeEqual, decodeBase64UrlStrict, isEpochSeconds, nowSeconds } from './signedValue';

export const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs';
// Google の ID トークンの発行者として受け付ける値
const GOOGLE_ISSUERS: ReadonlySet<string> = new Set(['https://accounts.google.com', 'accounts.google.com']);

// Google への要求の上限時間（ミリ秒）
const FETCH_TIMEOUT_MS = 10_000;
// JWKS の Cache-Control に max-age が無いときの保持時間（秒）
const DEFAULT_JWKS_MAX_AGE_SECONDS = 300;
// 知らない kid で JWKS を取り直す最短の間隔（秒）。不正なトークンで Google への要求を増やさせない
const JWKS_REFETCH_MIN_INTERVAL_SECONDS = 60;
// exp・iat の時計のずれの許容（秒）
const CLOCK_SKEW_SECONDS = 60;

export type OidcErrorCode =
  | 'token_request_failed'
  | 'token_response_invalid'
  | 'jwks_fetch_failed'
  | 'id_token_malformed'
  | 'id_token_alg'
  | 'id_token_unknown_kid'
  | 'id_token_signature'
  | 'id_token_iss'
  | 'id_token_aud'
  | 'id_token_expired'
  | 'id_token_iat'
  | 'id_token_nonce';

export class OidcError extends Error {
  constructor(readonly code: OidcErrorCode) {
    super(`oidc: ${code}`);
    this.name = 'OidcError';
  }
}

export function redirectUriOf(config: AuthConfig): string {
  return `${config.appOrigin}/auth/callback`;
}

export function buildAuthorizationUrl(
  config: AuthConfig,
  params: { state: string; nonce: string; codeChallenge: string },
): string {
  const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUriOf(config),
    response_type: 'code',
    scope: 'openid email',
    state: params.state,
    nonce: params.nonce,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return url.toString();
}

/** 認可コードをトークンに交換し、ID トークンだけを返す */
export async function exchangeCode(config: AuthConfig, code: string, codeVerifier: string): Promise<string> {
  // 通信の失敗・時間切れ・2xx 以外はまとめて交換の失敗（Google のエラー本文は読まない）
  let res: Response;
  try {
    res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUriOf(config),
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }).toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new OidcError('token_request_failed');
  }
  if (!res.ok) throw new OidcError('token_request_failed');

  // 応答から id_token だけを取り出す（access_token などは読み捨てる）
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new OidcError('token_response_invalid');
  }
  const idToken = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).id_token : undefined;
  if (typeof idToken !== 'string' || idToken === '') throw new OidcError('token_response_invalid');
  return idToken;
}

// ---- JWKS（Google の公開鍵）のキャッシュ ----
// Cloud Run は 1 インスタンスなのでプロセス内のキャッシュで足りる。
// Google への要求を増やさせないため、次の 3 つを守る:
//   - 取得に失敗したら 60 秒間は取りに行かず、鍵が要る要求はすぐ jwks_fetch_failed にする
//     （期限切れのキャッシュがあっても、その間は古い鍵を使わない）
//   - 同時に来た要求は、進行中の 1 回の取得を共有する
//   - 有効なキャッシュに無い kid での取り直しは 60 秒に 1 回まで

interface JwksCache {
  keys: Map<string, crypto.KeyObject>;
  /** この時刻（秒）を過ぎたら取り直す */
  expiresAt: number;
}

let jwksCache: JwksCache | null = null;
// 最後に JWKS を取りに行った時刻（秒）。成功・失敗を問わず記録し、知らない kid での取り直しの間隔を守る
let lastJwksFetchAt: number | null = null;
// 最後に取得に失敗した時刻（秒）。成功したら null に戻す
let lastJwksFailureAt: number | null = null;
// 進行中の取得。終わったら（成功・失敗とも）null に戻す
let jwksInFlight: Promise<JwksCache> | null = null;

/** テスト専用。JWKS のキャッシュと取得の状態を捨てる。本番（NODE_ENV=production）では throw する。 */
export function __resetJwksCacheForTest(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__resetJwksCacheForTest must not be called in production');
  }
  jwksCache = null;
  lastJwksFetchAt = null;
  lastJwksFailureAt = null;
  jwksInFlight = null;
}

function maxAgeOf(cacheControl: string | null): number {
  const match = cacheControl === null ? null : /(?:^|[,\s])max-age=(\d+)/i.exec(cacheControl);
  return match ? Number(match[1]) : DEFAULT_JWKS_MAX_AGE_SECONDS;
}

/** JWK の一覧から、RS256 の署名に使える RSA の鍵だけを kid ごとに読む */
function parseJwks(body: unknown): Map<string, crypto.KeyObject> {
  const keys = new Map<string, crypto.KeyObject>();
  const list = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).keys : undefined;
  if (!Array.isArray(list)) return keys;
  for (const jwk of list as unknown[]) {
    if (typeof jwk !== 'object' || jwk === null) continue;
    const { kid, kty, alg, use } = jwk as Record<string, unknown>;
    if (typeof kid !== 'string' || kty !== 'RSA') continue;
    if (alg !== undefined && alg !== 'RS256') continue;
    if (use !== undefined && use !== 'sig') continue;
    try {
      keys.set(kid, crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' }));
    } catch {
      // 読めない鍵は飛ばす（他の鍵で検証できればよい）
    }
  }
  return keys;
}

async function fetchJwks(now: number): Promise<JwksCache> {
  lastJwksFetchAt = now;
  try {
    const res = await fetch(GOOGLE_JWKS_URI, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('jwks status');
    const cache: JwksCache = {
      keys: parseJwks(await res.json()),
      expiresAt: now + maxAgeOf(res.headers.get('cache-control')),
    };
    jwksCache = cache;
    lastJwksFailureAt = null;
    return cache;
  } catch {
    lastJwksFailureAt = now;
    throw new OidcError('jwks_fetch_failed');
  }
}

/** 進行中の取得があればそれを共有し、無ければ始める。直前の失敗から 60 秒以内なら取りに行かずに失敗させる */
function sharedJwksFetch(now: number): Promise<JwksCache> {
  if (jwksInFlight !== null) return jwksInFlight;
  if (lastJwksFailureAt !== null && now - lastJwksFailureAt < JWKS_REFETCH_MIN_INTERVAL_SECONDS) {
    return Promise.reject(new OidcError('jwks_fetch_failed'));
  }
  jwksInFlight = fetchJwks(now).finally(() => {
    jwksInFlight = null;
  });
  return jwksInFlight;
}

/**
 * kid に対応する公開鍵を返す。
 * キャッシュが有効でその kid があれば使う。キャッシュが無い・切れていれば取り直す。
 * 有効なキャッシュに無い kid は鍵の入れ替わりとみなして取り直すが、直前の取得から 60 秒以内なら取り直さない。
 * 見つからなければ null。
 */
async function publicKeyFor(kid: string, now: number): Promise<crypto.KeyObject | null> {
  const valid = jwksCache !== null && jwksCache.expiresAt > now ? jwksCache : null;
  const cached = valid?.keys.get(kid);
  if (cached !== undefined) return cached;
  // 有効なキャッシュに無い kid でも、直前の取得の失敗による待ちを先に確かめる（jwks_fetch_failed にする）
  const throttledByFailure =
    lastJwksFailureAt !== null && now - lastJwksFailureAt < JWKS_REFETCH_MIN_INTERVAL_SECONDS;
  if (
    valid !== null &&
    !throttledByFailure &&
    lastJwksFetchAt !== null &&
    now - lastJwksFetchAt < JWKS_REFETCH_MIN_INTERVAL_SECONDS
  ) {
    return null;
  }
  return (await sharedJwksFetch(now)).keys.get(kid) ?? null;
}

// ---- ID トークンの検証 ----

export interface IdTokenClaims {
  [claim: string]: unknown;
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  const bytes = decodeBase64UrlStrict(segment);
  if (bytes === null) throw new OidcError('id_token_malformed');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new OidcError('id_token_malformed');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new OidcError('id_token_malformed');
  return value as Record<string, unknown>;
}

/**
 * ID トークンを検証し、クレームを返す。
 * 確かめる順: 形 → alg が RS256 → kid の鍵 → 署名 → iss → aud → exp → iat → nonce。
 */
export async function verifyIdToken(
  idToken: string,
  expected: { clientId: string; nonce: string },
  now: number = nowSeconds(),
): Promise<IdTokenClaims> {
  const segments = idToken.split('.');
  if (segments.length !== 3) throw new OidcError('id_token_malformed');
  const [headerB64, payloadB64, signatureB64] = segments;

  // ヘッダー（alg は RS256 に固定する。none や HS256 への差し替えを受け付けない）
  const header = decodeJsonSegment(headerB64);
  if (header.alg !== 'RS256') throw new OidcError('id_token_alg');
  if (typeof header.kid !== 'string') throw new OidcError('id_token_malformed');
  const claims = decodeJsonSegment(payloadB64);
  const signature = decodeBase64UrlStrict(signatureB64);
  if (signature === null) throw new OidcError('id_token_malformed');

  // 署名（受け取ったままの header.payload の文字列に対して検証する）
  const key = await publicKeyFor(header.kid, now);
  if (key === null) throw new OidcError('id_token_unknown_kid');
  const signed = Buffer.from(`${headerB64}.${payloadB64}`, 'ascii');
  if (!crypto.verify('RSA-SHA256', signed, key, signature)) throw new OidcError('id_token_signature');

  // クレーム（aud は配列を受け付けない。単一のクライアント向けに発行されたものだけを通す）
  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss)) throw new OidcError('id_token_iss');
  if (typeof claims.aud !== 'string' || claims.aud !== expected.clientId) throw new OidcError('id_token_aud');
  if (!isEpochSeconds(claims.exp) || claims.exp <= now - CLOCK_SKEW_SECONDS) throw new OidcError('id_token_expired');
  if (!isEpochSeconds(claims.iat) || claims.iat > now + CLOCK_SKEW_SECONDS) throw new OidcError('id_token_iat');
  if (typeof claims.nonce !== 'string' || !constantTimeEqual(claims.nonce, expected.nonce)) throw new OidcError('id_token_nonce');
  return claims;
}
