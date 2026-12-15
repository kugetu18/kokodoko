/**
 * POST /auth/logout
 *
 * セッション Cookie を消してログアウト画面へ送る。Google 側のログアウトはしない。
 * 他サイトから送らせるログアウト（CSRF）を防ぐため、Origin が APP_ORIGIN と完全に一致する要求だけを受け付ける。
 */
import type { NextRequest, NextResponse } from 'next/server';
import { forbiddenResponse, gateAuthRoute, originMatches, redirectWithinApp } from '@/lib/auth/responses';
import { authCookieAttributes, sessionCookieName } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export function POST(request: NextRequest): NextResponse {
  const gated = gateAuthRoute();
  if ('response' in gated) return gated.response;
  const { config } = gated;

  if (!originMatches(request.headers, config)) return forbiddenResponse(request.nextUrl.pathname);

  const res = redirectWithinApp(config, '/auth/signed-out', 303);
  // 発行時と同じ属性で上書きして消す（__Host- の Cookie は Secure と Path=/ が揃わないと消えない）
  res.cookies.set(sessionCookieName(config), '', authCookieAttributes(config, 0));
  return res;
}
