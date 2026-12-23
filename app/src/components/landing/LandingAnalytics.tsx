/**
 * 紹介ページのアクセス解析（GA4）のタグ。使うと middleware が決めた要求でだけ、script を 2 つ出す。
 *
 * - 紹介ページ（/）の page.tsx にだけ置く。全体の layout に置くと、来館者画面や管理画面にも載るため。
 * - next/script を読み込めるのは、紹介ページのファイルのうちここだけ（eslint.config.mjs で縛っている）。
 * - どちらの Script にも nonce を渡す。next/script は、画面の引き継ぎの後に足す script には nonce を自動で付けず、
 *   付いていない起動用の script は CSP に止められるため。
 * - 起動用の script を先に置く（Script は並べた順に足される）。
 */
import Script from 'next/script';
import { ANALYTICS_BOOTSTRAP, ANALYTICS_TAG_URL } from './landingAnalyticsTag';
import { readLandingAnalyticsNonce } from './landingRequest';

export default async function LandingAnalytics() {
  const nonce = await readLandingAnalyticsNonce();
  if (nonce === null) return null;
  return (
    <>
      <Script id="landing-analytics-bootstrap" nonce={nonce}>
        {ANALYTICS_BOOTSTRAP}
      </Script>
      <Script id="landing-analytics-tag" nonce={nonce} src={ANALYTICS_TAG_URL} />
    </>
  );
}
