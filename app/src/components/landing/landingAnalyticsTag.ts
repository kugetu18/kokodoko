/**
 * 紹介ページに入れるアクセス解析（GA4）のタグの中身。測定 ID・タグの URL・起動用の script の文字列。
 *
 * - タグは読み込まれた時点で計測を始めるので、使わないときは script ごと出さない（LandingAnalytics.tsx）。
 * - 起動用の script は、設定（set）を開始（js）より先に書く。逆にすると、最初の計測に設定が効かず、
 *   Cookie が親のドメイン全体に付き、広告向けの機能も止まらない。
 * - 画面の部品（.tsx）は試験から確かめにくいので、文字列はこの .ts で作って試験する。
 */

// GA4 の測定 ID。ページを開けば誰でも見える値で、秘密ではない
export const MEASUREMENT_ID = 'G-VCFJJVBXWN';

export const ANALYTICS_TAG_URL = `https://www.googletagmanager.com/gtm.js?id=${MEASUREMENT_ID}`;

// タグの設定
const TAG_SETTINGS = {
  // Cookie をこのホストだけに付ける（既定では、親のドメインに付いてほかのサブドメインにも届く）
  cookie_domain: 'none',
  // 広告向けの機能（Google シグナルと、広告のパーソナライズ）を使わない
  allow_google_signals: false,
  allow_ad_personalization_signals: false,
} as const;

/** タグより先に動かす起動用の script。gtag は、タグの決まりで引数を arguments のまま積む */
export const ANALYTICS_BOOTSTRAP = [
  'window.dataLayer = window.dataLayer || [];',
  'function gtag(){window.dataLayer.push(arguments);}',
  `gtag('set', ${JSON.stringify(TAG_SETTINGS)});`,
  "gtag('js', new Date());",
].join('\n');
