/**
 * 紹介ページ（/）の設定。
 *
 * デモ用の来館者画面へのリンクは、ここの定数 DEMO_ANCHOR_ID からだけ作る（データベースは読まない）。
 * 紹介ページはログインなしで開けるので、データを読むと公開してよいか分からない QR の ID が漏れうるため。
 * 空文字にすると、リンクもその周りの文言も出さない。
 * リンクのそばに置く QR の URL も、同じリンク先（demoAnchorHref）から作る（2 か所に書くと食い違うため）。
 */
import { isLandingAppOrigin } from './landingOrigin';

// 公開リポジトリのトップ（フッターのリンク先）。紹介ページは @/app/privacy/* を読み込めないので、ここに持つ。
// プライバシーポリシーの問い合わせ先（operatorInfo.ts の CONTACT_URL）はこの URL の /issues で、
// 食い違わないことを landingConfig.test.ts で確かめている
export const LANDING_GITHUB_URL = 'https://github.com/kugetu18/kokodoko';

// デモに使うアンカー（QR）の ID。リンク先は「中央広場のレストハウス」。
// 空文字や、形が合わない値（下の isValidAnchorId が false）にすると、リンクは出さない
export const DEMO_ANCHOR_ID: string = 'anchor_mxn07x2xkg9m7n';

// アンカーの ID として受け付ける形。アプリが作る ID（lib/id.ts の generateId の「接頭辞_英数字」）は
// 英小文字・数字・下線だけなので、それに手で作る ID 向けの英大文字とハイフンを足した範囲に絞る。
// スラッシュ・ドット・% などを通すと、/g/ の外のパスや別の URL を指すリンクを作れてしまうため通さない
const ANCHOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** アンカーの ID として正しい形か（英数字・ハイフン・下線だけで 1〜64 文字） */
export function isValidAnchorId(value: string): boolean {
  return ANCHOR_ID_PATTERN.test(value);
}

/** デモの来館者画面へのリンク先。ID が空か形が合わないときは null（リンクを出さない） */
export function demoAnchorHref(anchorId: string = DEMO_ANCHOR_ID): string | null {
  return isValidAnchorId(anchorId) ? `/g/${anchorId}` : null;
}

/**
 * デモの来館者画面をひらく QR に入れる絶対 URL。公開元 URL が https の正しい origin で、リンク先があるときだけ作る。
 * それ以外（未設定・形の誤り・http。localhost も含む）は null（QR を出さない。リンクは別に出る）。
 * http を外すのは、手元の localhost などを入れた QR は、読んだスマートフォンからは開けないため。
 */
export function demoAnchorQrUrl(
  appOrigin: string | undefined,
  href: string | null = demoAnchorHref(),
): string | null {
  if (appOrigin === undefined || href === null) return null;
  if (!isLandingAppOrigin(appOrigin) || !appOrigin.startsWith('https://')) return null;
  // 正しい origin はパスも末尾スラッシュも持たないので、リンク先のパスをそのまま続けられる
  return `${appOrigin}${href}`;
}
