/**
 * CSP（Content-Security-Policy。ブラウザに読み込み・実行を許すものの一覧）の文字列を組み立てる純関数。
 *
 * 応答ごとに変わる nonce（使い捨ての乱数）を script に付け、nonce の付いた script だけを動かす方式。
 * 乱数の生成とヘッダーへの付与は middleware が行い、ここでは文字列を作るだけにする。
 */
import { ICON_PATHS, LANDING_PATH } from '@/lib/auth/accessPolicy';

/** report-only は違反を開発者ツールに出すだけで止めない。enforce は実際に止める。 */
export type CspMode = 'report-only' | 'enforce';

/** 今のモード。記録だけと実際に止めるの切り替えは、この値だけで行う。 */
export const CSP_MODE: CspMode = 'enforce';

/** 応答の種類。document は画面（HTML）、non-document は API・アイコン・middleware が自分で返す応答。 */
export type CspTarget =
  | { readonly kind: 'document'; readonly allowAnalytics: boolean }
  | { readonly kind: 'non-document' };

export const NON_DOCUMENT_TARGET: CspTarget = { kind: 'non-document' };

export interface CspOptions {
  /** 応答ごとに作り直す乱数（base64） */
  readonly nonce: string;
  /** `next dev` で動かしているか（NODE_ENV === 'development'） */
  readonly isDevelopment: boolean;
}

const TAG_MANAGER = 'https://www.googletagmanager.com';
const GOOGLE_ANALYTICS = 'https://*.google-analytics.com';
const GOOGLE = 'https://*.google.com';

const NON_DOCUMENT_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** モードに応じた応答ヘッダーの名前 */
export function cspHeaderName(mode: CspMode): string {
  return mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
}

/**
 * 通す要求のパスから、応答の種類と、アクセス解析（GA4）の送信先を許すかを決める。
 * アクセス解析を許すのは紹介ページ（`/` の完全一致）だけで、analyticsEnabled が真でもほかの画面には許さない。
 * 分からないパスは画面として扱う（画面以外のポリシーを画面に付けると、script も画像も動かなくなるため）。
 * ただし /api/ で始まるパスは、該当する API が実在するかを確かめずに画面以外として扱う。そのため、ログイン済みで
 * /api/ 配下の存在しない URL を開くと、404 の画面に画面以外用のポリシーが付き、装飾と script が止まる（文字とリンクは残る）。
 * 見るのはログイン中に誤った URL を開いた管理者に限られ、API の応答のポリシーを緩めないことを優先して、この挙動を受け入れている。
 */
export function resolveCspTarget(pathname: string, analyticsEnabled: boolean): CspTarget {
  if (pathname.startsWith('/api/') || ICON_PATHS.has(pathname)) return NON_DOCUMENT_TARGET;
  return { kind: 'document', allowAnalytics: analyticsEnabled && pathname === LANDING_PATH };
}

/** CSP のヘッダーの値を組み立てる */
export function buildCsp(target: CspTarget, { nonce, isDevelopment }: CspOptions): string {
  if (target.kind === 'non-document') return NON_DOCUMENT_POLICY;

  const nonceSource = `'nonce-${nonce}'`;
  const scriptSrc = ["'self'", nonceSource, "'strict-dynamic'"];
  // 開発時は nonce の無い <style> が差し込まれる。nonce が並ぶと 'unsafe-inline' は無効になるので、nonce の代わりに書く
  const styleSrcElem = ["'self'", isDevelopment ? "'unsafe-inline'" : nonceSource];
  const imgSrc = ["'self'", 'blob:'];
  const connectSrc = ["'self'"];

  if (target.allowAnalytics) {
    scriptSrc.push(TAG_MANAGER);
    imgSrc.push(TAG_MANAGER, GOOGLE_ANALYTICS);
    connectSrc.push(TAG_MANAGER, GOOGLE_ANALYTICS, GOOGLE);
  }

  if (isDevelopment) {
    // 開発時の React と Next は、エラーの表示と差し替えのために eval を使う
    scriptSrc.push("'unsafe-eval'");
  }

  return [
    "default-src 'self'",
    // Next は script-src で始まる最初のディレクティブからだけ nonce を読むので、script-src-* を足すときは必ずこの後に置く
    `script-src ${scriptSrc.join(' ')}`,
    // nonce を書くと同じディレクティブの 'unsafe-inline' が無効になり、-elem・-attr に対応していない
    // 古いブラウザで style 属性が効かなくなるため、ここには書かない
    "style-src 'self' 'unsafe-inline'",
    `style-src-elem ${styleSrcElem.join(' ')}`,
    "style-src-attr 'unsafe-inline'",
    `img-src ${imgSrc.join(' ')}`,
    "font-src 'self'",
    `connect-src ${connectSrc.join(' ')}`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
