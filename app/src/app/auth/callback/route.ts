/**
 * GET /auth/callback
 *
 * Google から戻ったところ。次の順に確かめ、最初に失敗したところで止める:
 *   1. トランザクション Cookie の署名・期限                → 失敗
 *   2. クエリの state があり、Cookie の state と一致する    → 失敗
 *   3. クエリに error がある                               → 失敗
 *   4. 認可コードを ID トークンに交換                      → 失敗
 *   5. ID トークンの署名とクレーム（nonce を含む）           → 失敗
 *   6. email_verified が true（真偽値の true だけ）          → 拒否
 *   7. メールアドレスが許可リストにある                    → 拒否
 *
 * 結果:
 *   - 許可   → セッション Cookie を発行し、トランザクションに入れた戻り先へ 303
 *   - 拒否   → 既存のセッション Cookie も消し、/auth/denied へ 303
 *   - 失敗   → /auth/signed-out?reason=failed へ 303（自動でログインをやり直さない。ループさせない）
 *
 * トランザクション Cookie は、1〜2 を通った（このブラウザーが始めたログインへの応答だと確かめられた）後の
 * どの結果でも消す（使い回させない）。1〜2 で失敗したときは消さない。他サイトから偽の callback を
 * 開かせて、進行中のログインを中断させられないようにするため。
 */
import type { NextRequest, NextResponse } from 'next/server';
import { normalizeEmail, type AuthConfig } from '@/lib/auth/config';
import { exchangeCode, OidcError, verifyIdToken } from '@/lib/auth/googleOidc';
import { maskEmail } from '@/lib/auth/maskEmail';
import { decodeTransaction, sanitizeReturnTo, transactionCookieName } from '@/lib/auth/oauthTransaction';
import { gateAuthRoute, redirectWithinApp } from '@/lib/auth/responses';
import { authCookieAttributes, createSessionValue, SESSION_MAX_AGE_SECONDS, sessionCookieName } from '@/lib/auth/session';
import { constantTimeEqual } from '@/lib/auth/signedValue';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

type Outcome =
  | { kind: 'allowed'; email: string; returnTo: string }
  | { kind: 'denied'; reason: 'email_unverified' | 'not_allowed' }
  | { kind: 'failed'; reason: string };

/** evaluate の進み具合。例外で抜けたときも、トランザクションを確かめ終えていたかで Cookie の扱いを決める */
interface Progress {
  transactionVerified: boolean;
}

/** 確かめる処理の本体。応答は作らず結果だけを返す（Cookie の後始末を一箇所にまとめるため） */
async function evaluate(request: NextRequest, config: AuthConfig, progress: Progress): Promise<Outcome> {
  const query = request.nextUrl.searchParams;

  // 1〜2. トランザクションと state（ここを通るまでは、このブラウザーのログインへの応答とみなさない）
  const tx = decodeTransaction(request.cookies.get(transactionCookieName(config))?.value, config);
  if (tx === null) return { kind: 'failed', reason: 'invalid_transaction' };
  const state = query.get('state');
  if (state === null || !constantTimeEqual(state, tx.state)) return { kind: 'failed', reason: 'state_mismatch' };
  progress.transactionVerified = true;

  // 3. Google がエラーを返した（error の値や説明文はログにも出さない）
  if (query.has('error')) return { kind: 'failed', reason: 'provider_error' };

  // 4〜5. コードの交換と ID トークンの検証
  const code = query.get('code');
  if (code === null || code === '') return { kind: 'failed', reason: 'missing_code' };
  const idToken = await exchangeCode(config, code, tx.codeVerifier);
  const claims = await verifyIdToken(idToken, { clientId: config.clientId, nonce: tx.nonce });

  // 6. メールアドレスの確認済み（文字列の "true" などは通さない）
  if (claims.email_verified !== true || typeof claims.email !== 'string') {
    return { kind: 'denied', reason: 'email_unverified' };
  }

  // 7. 許可リスト（前後の空白と大文字小文字だけを揃えて完全一致）
  const email = normalizeEmail(claims.email);
  if (!config.allowedEmails.includes(email)) return { kind: 'denied', reason: 'not_allowed' };
  return { kind: 'allowed', email, returnTo: sanitizeReturnTo(tx.returnTo, config.appOrigin) };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const gated = gateAuthRoute();
  if ('response' in gated) return gated.response;
  const { config } = gated;

  // 想定外の例外も失敗として扱う（応答と、確かめ終えたトランザクションの Cookie の削除を必ず通す）
  const progress: Progress = { transactionVerified: false };
  let outcome: Outcome;
  try {
    outcome = await evaluate(request, config, progress);
  } catch (e) {
    outcome = { kind: 'failed', reason: e instanceof OidcError ? e.code : 'unexpected_error' };
  }

  // 結果ごとの応答とログ（ログには理由コードと伏せたメールアドレスだけを出し、トークンやコードは出さない）
  let res: NextResponse;
  if (outcome.kind === 'allowed') {
    void logger.info({ event: 'auth.login_succeeded', email: maskEmail(outcome.email) });
    res = redirectWithinApp(config, outcome.returnTo, 303);
    res.cookies.set(
      sessionCookieName(config),
      createSessionValue(outcome.email, config),
      authCookieAttributes(config, SESSION_MAX_AGE_SECONDS),
    );
  } else if (outcome.kind === 'denied') {
    void logger.warn({ event: 'auth.login_denied', reason: outcome.reason });
    res = redirectWithinApp(config, '/auth/denied', 303);
    res.cookies.set(sessionCookieName(config), '', authCookieAttributes(config, 0));
  } else {
    void logger.warn({ event: 'auth.login_failed', reason: outcome.reason });
    res = redirectWithinApp(config, '/auth/signed-out?reason=failed', 303);
  }

  // トランザクション Cookie は、確かめ終えていれば発行時と同じ属性で上書きして消す
  if (progress.transactionVerified) {
    res.cookies.set(transactionCookieName(config), '', authCookieAttributes(config, 0));
  }
  return res;
}
