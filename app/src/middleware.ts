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
 *
 * CSP もここで付ける。authorize() は「通す」か「この応答を返す」かだけを決め、nonce の生成とヘッダーの付与は
 * middleware() の 1 か所で行う（判定の分岐が増えても、CSP の付け漏れが起きないようにするため）。
 */
import { randomBytes } from 'node:crypto';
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
import { env } from '@/lib/env';
import { ANALYTICS_HEADER, ANALYTICS_HEADER_ON, isAnalyticsEnabled } from '@/lib/security/analytics';
import {
  buildCsp,
  CSP_MODE,
  cspHeaderName,
  NON_DOCUMENT_TARGET,
  resolveCspTarget,
} from '@/lib/security/csp';

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

// 結果を出すだけの認証の画面。画面（page.tsx）は 503 を返せないので、設定の確認をここで行う
const AUTH_RESULT_PAGES: ReadonlySet<string> = new Set(['/auth/denied', '/auth/signed-out']);

// 要求を通すという判定。応答を返す判定（NextResponse）と型で区別する
const PASS = 'pass';
type Decision = typeof PASS | NextResponse;

const NONCE_BYTES = 16;
const NONCE_HEADER = 'x-nonce';

/** 公開の要求の扱い。認証の結果の画面だけは設定が無ければ閉じる（開発で未設定なら 404） */
function handlePublic(pathname: string): Decision {
  if (!AUTH_RESULT_PAGES.has(pathname)) return PASS;
  const gate = resolveAuthGate();
  if (gate.kind === 'unavailable') return unavailableResponse(gate);
  if (gate.kind === 'disabled') return notFoundResponse();
  return PASS;
}

/** 要求を通すか、代わりにどの応答を返すかを決める */
function authorize(request: NextRequest): Decision {
  const { pathname, search } = request.nextUrl;
  const { method } = request;
  if (classifyRequest(method, pathname) === 'public') return handlePublic(pathname);

  // 設定の状態で、閉じる・認証なしで通す・認証する、を分ける
  const gate = resolveAuthGate();
  if (gate.kind === 'unavailable') return unavailableResponse(gate);
  if (gate.kind === 'disabled') {
    noteAuthDisabledInDevelopment();
    return PASS;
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
  return PASS;
}

/**
 * ページの描画へ渡す要求ヘッダー。Next は要求ヘッダーの CSP から nonce を読み、自分の script に付ける。
 * Next は Content-Security-Policy を Report-Only より先に読むので、外から届いた値が残っていると、
 * そちらの nonce が使われてしまう。どちらの名前も消してから、自分の値だけを入れる。
 * アクセス解析の印も同じで、外から届いた値は必ず消し、使うと決めた要求にだけ入れる。
 */
function headersForRender(
  request: NextRequest,
  { nonce, cspName, csp, allowAnalytics }: { nonce: string; cspName: string; csp: string; allowAnalytics: boolean },
): Headers {
  const headers = new Headers(request.headers);
  headers.delete(cspHeaderName('enforce'));
  headers.delete(cspHeaderName('report-only'));
  headers.set(NONCE_HEADER, nonce);
  headers.set(cspName, csp);
  headers.delete(ANALYTICS_HEADER);
  if (allowAnalytics) headers.set(ANALYTICS_HEADER, ANALYTICS_HEADER_ON);
  return headers;
}

export function middleware(request: NextRequest): NextResponse {
  const decision = authorize(request);
  const nonce = randomBytes(NONCE_BYTES).toString('base64');
  // アクセス解析（GA4）を使うかは、ここで 1 回だけ決める。CSP で許すことと、画面にタグを出すことが食い違わないように、
  // 画面へは判定の結果をヘッダーで渡す。紹介ページ（/）以外で使わないことは resolveCspTarget が受け持つ
  const analyticsEnabled = isAnalyticsEnabled(env.appOrigin, request.headers.get('host'));
  const target =
    decision === PASS ? resolveCspTarget(request.nextUrl.pathname, analyticsEnabled) : NON_DOCUMENT_TARGET;
  const allowAnalytics = target.kind === 'document' && target.allowAnalytics;
  const csp = buildCsp(target, { nonce, isDevelopment: process.env.NODE_ENV === 'development' });
  const cspName = cspHeaderName(CSP_MODE);

  const response =
    decision === PASS
      ? NextResponse.next({ request: { headers: headersForRender(request, { nonce, cspName, csp, allowAnalytics }) } })
      : decision;
  response.headers.set(cspName, csp);
  return response;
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
