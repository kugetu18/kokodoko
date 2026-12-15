/**
 * 管理画面・更新系 API（全 QR の一覧 /admin/anchors を含む）を Google ログインのセッションで守る middleware。
 *
 * 公開・保護の判定は matcher でなくコードの許可リスト（classifyRequest）で行う。
 * matcher で外したパスは middleware を通らず認証なしで公開になるため、matcher で外すのは
 * データを持たない静的アセットと favicon だけにしている。
 *
 * ここでは同期処理だけを行う（署名付き Cookie の HMAC の検証と許可リストの照合）。Google への通信はしない。
 *
 * 保護パスの扱い（設定の状態は lib/auth/config.ts の resolveAuthGate）:
 *   - 設定済み・セッションなし → 画面の GET|HEAD はログインへ 307、API とそれ以外のメソッドは 401
 *   - 設定済み・セッションあり → GET|HEAD 以外は Origin が APP_ORIGIN と一致しなければ 403（CSRF 対策）
 *   - 本番で未設定・設定の誤り → 503（閉じる）
 *   - 開発・テストで未設定     → 認証なしで通す（今の開発手順を変えないため）
 *
 * 認証の失敗はログに出さない（総当たりでログが溢れるため）。
 */
import { NextResponse, type NextRequest } from 'next/server';
import { classifyRequest } from '@/lib/auth/accessPolicy';
import { resolveAuthGate } from '@/lib/auth/config';
import {
  forbiddenResponse,
  noteAuthDisabledInDevelopment,
  notFoundResponse,
  originMatches,
  redirectWithinApp,
  unauthorizedResponse,
  unavailableResponse,
} from '@/lib/auth/responses';
import { sessionCookieName, verifySessionValue } from '@/lib/auth/session';

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

// 結果を出すだけの認証の画面。画面（page.tsx）は 503 を返せないので、設定の確認をここで行う
const AUTH_RESULT_PAGES: ReadonlySet<string> = new Set(['/auth/denied', '/auth/signed-out']);

/** 公開の要求の扱い。認証の結果の画面だけは設定が無ければ閉じる（開発で未設定なら 404） */
function handlePublic(pathname: string): NextResponse {
  if (!AUTH_RESULT_PAGES.has(pathname)) return NextResponse.next();
  const gate = resolveAuthGate();
  if (gate.kind === 'unavailable') return unavailableResponse(gate);
  if (gate.kind === 'disabled') return notFoundResponse();
  return NextResponse.next();
}

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const { method } = request;
  if (classifyRequest(method, pathname) === 'public') return handlePublic(pathname);

  // 設定の状態で、閉じる・認証なしで通す・認証する、を分ける
  const gate = resolveAuthGate();
  if (gate.kind === 'unavailable') return unavailableResponse(gate);
  if (gate.kind === 'disabled') {
    noteAuthDisabledInDevelopment();
    return NextResponse.next();
  }
  const { config } = gate;

  // セッションが無い・無効: 画面の閲覧はログインへ送り、API と更新の要求は 401 にする
  const session = verifySessionValue(request.cookies.get(sessionCookieName(config))?.value, config);
  const isRead = READ_METHODS.has(method);
  if (session === null) {
    if (isRead && !pathname.startsWith('/api/')) {
      const next = encodeURIComponent(`${pathname}${search}`);
      return redirectWithinApp(config, `/auth/login?next=${next}`, 307);
    }
    return unauthorizedResponse(pathname);
  }

  // 更新の要求は、同じ origin のページから送られたものだけを通す（Origin が無いものも拒む）
  if (!isRead && !originMatches(request.headers, config)) return forbiddenResponse(pathname);
  return NextResponse.next();
}

export const config = {
  // node:crypto の HMAC と env.ts をそのまま使うため、Edge でなく Node で動かす
  runtime: 'nodejs',
  // 静的アセットと favicon 以外はすべて通す。公開・保護の判定はコードの許可リストで行う。
  // 除外は区切りの位置まで明示する。前方一致だけだと `/_next/staticx` や `/favicon.ico/x` まで
  // middleware を通らず、認証なしで届いてしまうため。
  // Next はこの値を静的に読むので、定数のまま書く
  matcher: ['/((?!_next/static(?:/|$)|favicon\\.ico$).*)'],
};
