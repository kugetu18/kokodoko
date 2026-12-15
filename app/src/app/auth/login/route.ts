/**
 * GET /auth/login?next=<アプリ内の相対パス>
 *
 * Google のログインを始める。state・nonce・PKCE の code_verifier と検査済みの戻り先を
 * 署名付きのトランザクション Cookie に入れ、Google の同意画面へ 302 で送る。
 */
import { NextResponse, type NextRequest } from 'next/server';
import { buildAuthorizationUrl } from '@/lib/auth/googleOidc';
import {
  codeChallengeOf,
  createTransaction,
  encodeTransaction,
  sanitizeReturnTo,
  TRANSACTION_MAX_AGE_SECONDS,
  transactionCookieName,
} from '@/lib/auth/oauthTransaction';
import { gateAuthRoute } from '@/lib/auth/responses';
import { authCookieAttributes } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest): NextResponse {
  const gated = gateAuthRoute();
  if ('response' in gated) return gated.response;
  const { config } = gated;

  const returnTo = sanitizeReturnTo(request.nextUrl.searchParams.get('next'), config.appOrigin);
  const tx = createTransaction(returnTo);
  const location = buildAuthorizationUrl(config, {
    state: tx.state,
    nonce: tx.nonce,
    codeChallenge: codeChallengeOf(tx.codeVerifier),
  });

  const res = new NextResponse(null, { status: 302, headers: { 'Cache-Control': 'no-store', Location: location } });
  res.cookies.set(
    transactionCookieName(config),
    encodeTransaction(tx, config),
    authCookieAttributes(config, TRANSACTION_MAX_AGE_SECONDS),
  );
  return res;
}
