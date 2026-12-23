/**
 * アクセス解析（GA4）を使うかの判定。middleware だけが呼び、CSP と画面の両方がこの 1 回の判定に従う。
 *
 * 手元の開発・CI のコンテナ・画面の試験・デプロイ前の確認用の URL から、本番の計測へ送らないようにするため、
 * 設定の公開元 URL（APP_ORIGIN）と、要求の Host の両方が本番のものであるときだけ使う。
 *   - 確認用の URL は本番と同じ設定で動くので、APP_ORIGIN だけでは見分けられない
 *   - Host は外から好きに付けられるので、Host だけでは手元や CI で有効にできてしまう
 * Host は一致を比べるのに使うだけで、応答には書き出さない。どちらかが食い違えば「使わない」に倒れる。
 */

/** 計測する本番の公開元 URL。公開元のドメインを変えるときは、ここも変える（変え忘れると計測が止まる） */
export const ANALYTICS_ORIGIN = 'https://kokodoko.kugetsu.com';

const ANALYTICS_HOST = new URL(ANALYTICS_ORIGIN).host;

/**
 * 判定の結果を、middleware から紹介ページの描画へ渡す要求ヘッダーの名前と値（使わないときは付けない）。
 * 紹介ページのファイルはこのファイルを読み込めないので、読み口（landingRequest.ts）にも同じ綴りがある
 */
export const ANALYTICS_HEADER = 'x-landing-analytics';
export const ANALYTICS_HEADER_ON = '1';

/** 公開元 URL の設定値と、要求の Host ヘッダーから、アクセス解析を使うかを決める */
export function isAnalyticsEnabled(appOrigin: string | undefined, host: string | null): boolean {
  return appOrigin === ANALYTICS_ORIGIN && host === ANALYTICS_HOST;
}
