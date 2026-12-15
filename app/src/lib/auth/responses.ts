/**
 * 認証まわりの応答（middleware と /auth の route で共有する）。
 *
 * リダイレクト先はすべて APP_ORIGIN + 固定のパスで組み立てる。要求の URL・Host・X-Forwarded-Host から
 * origin を取らない（偽の Host ヘッダーで外部へ飛ばされないようにする）。
 */
import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { resolveAuthGate, type AuthConfig, type AuthGate } from './config';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;
const TEXT_HEADERS = { ...NO_STORE, 'Content-Type': 'text/plain; charset=utf-8' } as const;

// 設定の不備・開発での無効化を知らせるログは、要求のたびに出すと溢れるのでプロセスで 1 回だけにする
let configMissingLogged = false;
let disabledInDevelopmentLogged = false;

/** テスト専用。ログを 1 回だけに抑えるフラグを戻す。本番（NODE_ENV=production）では throw する。 */
export function __resetAuthLogFlagsForTest(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__resetAuthLogFlagsForTest must not be called in production');
  }
  configMissingLogged = false;
  disabledInDevelopmentLogged = false;
}

/** 設定の不備で閉じる 503。どの設定が足りないかは外に見せず（中立の文言）、変数名だけをログに出す */
export function unavailableResponse(gate: Extract<AuthGate, { kind: 'unavailable' }>): NextResponse {
  if (!configMissingLogged) {
    configMissingLogged = true;
    void logger.error({ event: 'auth.config_missing', missing: gate.missing, invalid: gate.invalid });
  }
  return new NextResponse('管理機能は現在利用できません', { status: 503, headers: TEXT_HEADERS });
}

/** 開発で設定が無いため認証なしで通すことを、プロセスで 1 回だけ warn で知らせる */
export function noteAuthDisabledInDevelopment(): void {
  if (!disabledInDevelopmentLogged) {
    disabledInDevelopmentLogged = true;
    void logger.warn({ event: 'auth.disabled_in_development' });
  }
}

export function notFoundResponse(): NextResponse {
  return new NextResponse('Not Found', { status: 404, headers: TEXT_HEADERS });
}

/** API は既存の API と同じ { success, error } の形で返す。画面は短いテキストで足りる */
function errorResponse(pathname: string, status: number, message: string): NextResponse {
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ success: false, error: message }, { status, headers: NO_STORE });
  }
  return new NextResponse(message, { status, headers: TEXT_HEADERS });
}

export function unauthorizedResponse(pathname: string): NextResponse {
  return errorResponse(pathname, 401, '認証が必要です');
}

export function forbiddenResponse(pathname: string): NextResponse {
  return errorResponse(pathname, 403, 'この操作は許可されていません');
}

/** APP_ORIGIN + 固定のパスへのリダイレクト。path は `/` で始まるアプリ内のパス */
export function redirectWithinApp(config: AuthConfig, path: string, status: 302 | 303 | 307): NextResponse {
  return new NextResponse(null, { status, headers: { ...NO_STORE, Location: `${config.appOrigin}${path}` } });
}

/** Origin ヘッダーが APP_ORIGIN と完全に一致するか（無いときは一致しない扱い） */
export function originMatches(headers: Headers, config: AuthConfig): boolean {
  return headers.get('origin') === config.appOrigin;
}

/**
 * /auth の route の入口で設定を確かめる。
 * 設定済みなら config を、そうでなければそのまま返す応答（開発で未設定なら 404、それ以外は 503）を返す。
 */
export function gateAuthRoute(): { config: AuthConfig } | { response: NextResponse } {
  const gate = resolveAuthGate();
  if (gate.kind === 'configured') return { config: gate.config };
  if (gate.kind === 'disabled') return { response: notFoundResponse() };
  return { response: unavailableResponse(gate) };
}
