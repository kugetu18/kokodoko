import { describe, expect, it } from 'vitest';
import { classifyRequest, type AccessClass } from './accessPolicy';

type Row = [method: string, pathname: string, expected: AccessClass];

// app/src/app 配下の page.tsx はすべて GET。紹介ページ（/）・来館者画面（/g/[anchorId]）・プライバシーポリシー（/privacy）だけが公開
const PAGES: Row[] = [
  ['GET', '/', 'public'],
  ['HEAD', '/', 'public'],
  ['GET', '/admin', 'protected'],
  // 全 QR の一覧は管理画面の配下なので、許可リストに載せず保護する
  ['GET', '/admin/anchors', 'protected'],
  ['GET', '/admin/areas/area-1', 'protected'],
  ['GET', '/admin/areas/area-1/knowledge', 'protected'],
  ['GET', '/admin/knowledge', 'protected'],
  ['GET', '/admin/labels', 'protected'],
  ['GET', '/admin/operations', 'protected'],
  ['GET', '/g/anchor-1', 'public'],
  ['HEAD', '/g/anchor-1', 'public'],
  ['GET', '/privacy', 'public'],
  ['HEAD', '/privacy', 'public'],
  // Server Actions は使っていないので、来館者画面でも読み取り以外は保護する
  ['POST', '/g/anchor-1', 'protected'],
];

// 各 route.ts が export しているメソッドすべて
const ROUTES: Row[] = [
  ['GET', '/api/admin/chat-control', 'protected'],
  ['POST', '/api/admin/chat-control', 'protected'],
  ['POST', '/api/admin/label-catalog', 'protected'],
  ['PATCH', '/api/admin/label-catalog/label-1', 'protected'],
  ['DELETE', '/api/admin/label-catalog/label-1', 'protected'],
  ['GET', '/api/anchors', 'protected'],
  ['POST', '/api/anchors', 'protected'],
  ['DELETE', '/api/anchors/anchor-1', 'protected'],
  ['GET', '/api/areas', 'protected'],
  ['POST', '/api/areas', 'protected'],
  ['GET', '/api/areas/area-1', 'protected'],
  ['PATCH', '/api/areas/area-1', 'protected'],
  ['DELETE', '/api/areas/area-1', 'protected'],
  ['POST', '/api/areas/area-1/map', 'protected'],
  ['POST', '/api/chat', 'public'],
  ['GET', '/api/health', 'public'],
  ['HEAD', '/api/health', 'public'],
  ['GET', '/api/knowledge', 'protected'],
  ['POST', '/api/knowledge', 'protected'],
  ['GET', '/api/knowledge/k-1', 'protected'],
  ['PATCH', '/api/knowledge/k-1', 'protected'],
  ['DELETE', '/api/knowledge/k-1', 'protected'],
  ['GET', '/api/maps/areas/a.png', 'public'],
  ['HEAD', '/api/maps/areas/a.png', 'public'],
  ['GET', '/api/maps/spots/s/1.png', 'public'],
  ['GET', '/api/spots', 'protected'],
  ['POST', '/api/spots', 'protected'],
  ['PATCH', '/api/spots/spot-1', 'protected'],
  ['DELETE', '/api/spots/spot-1', 'protected'],
  ['POST', '/api/spots/spot-1/image', 'protected'],
  ['DELETE', '/api/spots/spot-1/image', 'protected'],
];

// 公開のパスでも、許可したメソッド以外は保護する
const METHOD_MISMATCH: Row[] = [
  ['GET', '/api/chat', 'protected'],
  ['HEAD', '/api/chat', 'protected'],
  ['OPTIONS', '/api/chat', 'protected'],
  ['POST', '/api/maps/areas/a.png', 'protected'],
  ['PUT', '/api/maps/areas/a.png', 'protected'],
  ['DELETE', '/api/maps/areas/a.png', 'protected'],
  ['POST', '/api/health', 'protected'],
  ['OPTIONS', '/api/health', 'protected'],
  ['POST', '/favicon.ico', 'protected'],
  // メソッドは大文字だけを受け付ける。想定外の綴りは保護に倒す
  ['get', '/g/anchor-1', 'protected'],
  ['post', '/api/chat', 'protected'],
];

// 接頭辞の一致や後ろが空のパスで通さないこと（末尾スラッシュ付きの行は、関数に渡したときの判定。実際のサーバーでは手前で転送される）
const BOUNDARIES: Row[] = [
  ['GET', '/g', 'protected'],
  ['GET', '/g/', 'protected'],
  ['GET', '/gx', 'protected'],
  ['GET', '/G/anchor-1', 'protected'],
  ['GET', '/api/healthz', 'protected'],
  ['GET', '/api/health/', 'protected'],
  ['GET', '/api/health/x', 'protected'],
  ['POST', '/api/chatx', 'protected'],
  ['POST', '/api/chat/', 'protected'],
  ['POST', '/api/chat/x', 'protected'],
  ['GET', '/api/maps', 'protected'],
  ['GET', '/api/maps/', 'protected'],
  ['GET', '/api/mapsx/a.png', 'protected'],
  ['GET', '/_next', 'protected'],
  ['GET', '/_nextx/static/a.js', 'protected'],
  ['GET', '/favicon.icox', 'protected'],
];

// 紹介ページは `/` の完全一致と読み取りメソッドだけを公開にする（前方一致にすると全パスが公開になる）。
// `//` や `/index` などの別の綴りは保護に倒す
const LANDING: Row[] = [
  ['POST', '/', 'protected'],
  ['PUT', '/', 'protected'],
  ['DELETE', '/', 'protected'],
  ['OPTIONS', '/', 'protected'],
  ['get', '/', 'protected'],
  ['GET', '/index', 'protected'],
  ['GET', '/index.html', 'protected'],
  ['GET', '//', 'protected'],
  ['GET', '/admin/', 'protected'],
  ['GET', '/x', 'protected'],
];

// プライバシーポリシーは完全一致と読み取りメソッドだけを公開にする。
// 末尾スラッシュ付きは、関数に渡したときの判定として保護になる（実際のサーバーでは Next が先に末尾のスラッシュを外して 308 で転送する）
const PRIVACY: Row[] = [
  ['POST', '/privacy', 'protected'],
  ['PUT', '/privacy', 'protected'],
  ['DELETE', '/privacy', 'protected'],
  ['OPTIONS', '/privacy', 'protected'],
  ['get', '/privacy', 'protected'],
  ['GET', '/privacy/', 'protected'],
  ['GET', '/privacy/xxx', 'protected'],
  ['GET', '/privacy/xxx/yyy', 'protected'],
  ['HEAD', '/privacy/xxx', 'protected'],
  ['GET', '/privacyabc', 'protected'],
  ['GET', '/privacy.html', 'protected'],
  ['GET', '/privac', 'protected'],
  ['GET', '/Privacy', 'protected'],
  ['GET', '/PRIVACY', 'protected'],
  ['GET', '/admin/privacy', 'protected'],
  ['GET', '/g/privacy', 'public'],
];

// アイコンのファイルは完全一致と読み取りメソッドだけを公開にする（似た名前や別の階層は保護する）
const ICONS: Row[] = [
  ['GET', '/icon.svg', 'public'],
  ['HEAD', '/icon.svg', 'public'],
  ['GET', '/apple-icon.png', 'public'],
  ['HEAD', '/apple-icon.png', 'public'],
  ['POST', '/icon.svg', 'protected'],
  ['PUT', '/apple-icon.png', 'protected'],
  ['get', '/icon.svg', 'protected'],
  ['GET', '/icon.svg/', 'protected'],
  ['GET', '/icon.svg/x', 'protected'],
  ['GET', '/icon.svgx', 'protected'],
  ['GET', '/icon', 'protected'],
  ['GET', '/icon.png', 'protected'],
  ['GET', '/Icon.svg', 'protected'],
  ['GET', '/admin/icon.svg', 'protected'],
  ['GET', '/apple-icon.png.bak', 'protected'],
  ['GET', '/apple-icon', 'protected'],
];

// ログインの入口・結果の画面とログアウト（完全一致とメソッドの一致だけを公開にする）
const AUTH: Row[] = [
  ['GET', '/auth/login', 'public'],
  ['HEAD', '/auth/login', 'public'],
  ['GET', '/auth/callback', 'public'],
  ['HEAD', '/auth/callback', 'public'],
  ['GET', '/auth/denied', 'public'],
  ['HEAD', '/auth/denied', 'public'],
  ['GET', '/auth/signed-out', 'public'],
  ['HEAD', '/auth/signed-out', 'public'],
  ['POST', '/auth/logout', 'public'],
  ['POST', '/auth/login', 'protected'],
  ['POST', '/auth/callback', 'protected'],
  ['GET', '/auth/logout', 'protected'],
  ['HEAD', '/auth/logout', 'protected'],
  ['DELETE', '/auth/logout', 'protected'],
  ['post', '/auth/logout', 'protected'],
  ['GET', '/auth', 'protected'],
  ['GET', '/auth/', 'protected'],
  ['GET', '/auth/login/', 'protected'],
  ['GET', '/auth/loginx', 'protected'],
  ['GET', '/auth/callback/x', 'protected'],
  ['POST', '/auth/logout/', 'protected'],
  ['GET', '/auth/other', 'protected'],
  ['GET', '/Auth/login', 'protected'],
];

// ルートの無いパスと Next の内部
const OTHERS: Row[] = [
  ['GET', '/robots.txt', 'protected'],
  ['GET', '/__auth_probe', 'protected'],
  // ブラウザーが決め打ちで取りに来る名前。アイコンは app/apple-icon.png の名前で配っているので、こちらは公開しない
  ['GET', '/apple-touch-icon.png', 'protected'],
  ['OPTIONS', '/admin', 'protected'],
  ['GET', '/_next/static/chunks/main.js', 'public'],
  // 分類は /_next/ 配下すべて公開。/_next/image は分類が公開でも、next.config.mjs の images.unoptimized で 404 を返す
  ['GET', '/_next/image', 'public'],
  ['GET', '/_next/data/build-id/index.json', 'public'],
  ['POST', '/_next/webpack-hmr', 'public'],
  ['OPTIONS', '/_next/static/chunks/main.js', 'public'],
  ['GET', '/favicon.ico', 'public'],
  ['HEAD', '/favicon.ico', 'public'],
];

describe('classifyRequest', () => {
  it.each(PAGES)('ページ: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(ROUTES)('route: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(METHOD_MISMATCH)('メソッド違い: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(BOUNDARIES)('境界: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(LANDING)('紹介ページ: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(PRIVACY)('プライバシーポリシー: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(ICONS)('アイコン: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(AUTH)('認証: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });

  it.each(OTHERS)('その他: %s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });
});

// チャットの切り替えの画面と管理用 API。許可リストに載せていないので、どのメソッドでも保護される。
describe('classifyRequest: チャットの切り替え', () => {
  it.each<Row>([
    ['GET', '/admin/chat', 'protected'],
    ['HEAD', '/admin/chat', 'protected'],
    ['POST', '/api/admin/chat-control', 'protected'],
    ['GET', '/api/admin/chat-control', 'protected'],
  ])('%s %s → %s', (method, pathname, expected) => {
    expect(classifyRequest(method, pathname)).toBe(expected);
  });
});
