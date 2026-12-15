/**
 * 要求を「公開（認証なしで通す）」と「保護（ログイン済みのセッションが要る）」に分ける純関数。
 *
 * 許可リストに当たったものだけを公開にし、それ以外はすべて保護する（fail-closed）。
 * ページや API を新しく足しても、ここに足さない限り認証なしでは届かない。
 *
 * 公開にしているのは紹介ページ（LP）と来館者画面と、それが呼ぶ API と、ログインの入口と、Next の内部の配信だけ:
 *   - `GET|HEAD /`                  紹介ページ（完全一致だけ）。データも AI も認証の設定も見ない固定のページ。
 *                                   前方一致にすると全パスが公開になるので、`/` だけを比べる
 *   - `GET|HEAD /g/<anchorId>`      来館者画面（QR から開く）
 *   - `GET|HEAD /privacy`           プライバシーポリシー（完全一致だけ。配下のパスは公開しない）
 *   - `POST /api/chat`              来館者画面の質問
 *   - `GET|HEAD /api/maps/<path>`   来館者画面の地図画像（配信できるキーは route 側で限定している）
 *   - `GET|HEAD /api/health`        死活確認（DB・LLM・env に触れない）
 *   - `/_next/*`（すべてのメソッド）  ビルド成果物・開発時の HMR。データを持たない（画像変換の入口 /_next/image は
 *                                   分類が公開でも、next.config.mjs の images.unoptimized で 404 にしてある）
 *   - `GET|HEAD /favicon.ico`       matcher で外しているので通常は届かない。外し忘れたときの二重の守り
 *   - `GET|HEAD /icon.svg`・`/apple-icon.png`
 *                                   app/ に置いたアイコンのファイル（Next が全ページの <link> に載せる）。来館者画面や
 *                                   ログインの画面でもタブにアイコンを出すため。中身は固定の画像で、データを持たない
 *   - `GET|HEAD /auth/login`・`/auth/callback`・`/auth/denied`・`/auth/signed-out`、`POST /auth/logout`
 *                                   ログインの開始・戻り・結果の画面とログアウト。セッションが無くても届く必要がある。
 *                                   middleware の設定の確認より前に通るので、設定の状態は各 route 側でも確かめる
 *
 * 比べ方は完全一致か「接頭辞 + `/` の後に 1 文字以上」だけにする。
 * 末尾スラッシュ付きの `/privacy/` などは、この関数に渡れば保護に倒す。ただし実際のサーバーでは、Next が middleware より前に
 * 末尾のスラッシュを外したパスへ 308 で転送するので、転送先の `/privacy` が公開として扱われる（この関数に届くのは転送後のパス）。
 * `startsWith('/api/health')` のような書き方だと `/api/healthz` まで通ってしまうため。
 * メソッドは大文字のまま比べる。想定外の綴りは保護に倒れる。
 */

export type AccessClass = 'public' | 'protected';

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

// GET|HEAD で公開する認証の画面・route（完全一致。この関数は末尾スラッシュなどの別の綴りを保護に倒す。
// 実際のサーバーでは、末尾スラッシュ付きの要求は Next が middleware より前に、付かないパスへ 308 で転送する）
export const AUTH_READ_PATHS: ReadonlySet<string> = new Set([
  '/auth/login',
  '/auth/callback',
  '/auth/denied',
  '/auth/signed-out',
]);
// GET|HEAD で公開する紹介ページ（LP）。完全一致だけ（`/index` や `//` は保護に倒す）
export const LANDING_PATH = '/';
// GET|HEAD で公開するプライバシーポリシーのページ（完全一致。`/privacy/x` や `/privacyabc` は保護に倒す）
export const PRIVACY_PATH = '/privacy';
// GET|HEAD で公開するアイコンのファイル（完全一致。Next はハッシュを `?` の後ろに付けるので、パスはこの綴りのまま届く）
export const ICON_PATHS: ReadonlySet<string> = new Set(['/icon.svg', '/apple-icon.png']);
// POST で公開するログアウト（Origin の検査は route 側で行う）
export const AUTH_LOGOUT_PATH = '/auth/logout';

/** `pathname` が `prefix`（末尾は `/`）で始まり、その後に 1 文字以上あるか */
function hasNonEmptySuffix(pathname: string, prefix: string): boolean {
  return pathname.startsWith(prefix) && pathname.length > prefix.length;
}

export function classifyRequest(method: string, pathname: string): AccessClass {
  const isRead = READ_METHODS.has(method);

  if (isRead && hasNonEmptySuffix(pathname, '/g/')) return 'public';
  if (method === 'POST' && pathname === '/api/chat') return 'public';
  if (isRead && hasNonEmptySuffix(pathname, '/api/maps/')) return 'public';
  if (isRead && pathname === '/api/health') return 'public';
  if (pathname.startsWith('/_next/')) return 'public';
  if (isRead && pathname === '/favicon.ico') return 'public';
  if (isRead && ICON_PATHS.has(pathname)) return 'public';
  if (isRead && AUTH_READ_PATHS.has(pathname)) return 'public';
  if (isRead && pathname === LANDING_PATH) return 'public';
  if (isRead && pathname === PRIVACY_PATH) return 'public';
  if (method === 'POST' && pathname === AUTH_LOGOUT_PATH) return 'public';

  return 'protected';
}
