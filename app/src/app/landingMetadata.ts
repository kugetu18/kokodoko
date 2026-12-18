/**
 * 紹介ページ（/）の metadata（題・説明・SNS で共有されたときの見え方・正規の URL）。
 *
 * - URL は、アプリの公開元 URL（APP_ORIGIN）からだけ作る。要求の Host からは作らない
 *   （細工した Host を送られると、別のサイトの URL を SNS 用の指定に埋め込まれるため）。
 * - APP_ORIGIN が無いか正しくないとき（ローカル開発など）は、題と説明だけを返す。例外は投げない（ページは開ける）。
 * - URL は origin つきの完全な形で渡す。完全な形なら Next は metadataBase を使わない
 *   （metadataBase が無いと、Next は本番でも http://localhost:<PORT> を基点にしてしまう）。
 * - 検索エンジンに載ってよいページなので、検索に載せない指定（noindex）は付けない。
 *
 * TSX のファイルは試験から読み込めないため、試験で確かめられるようこの .ts に分けている。
 * 画像は呼ぶ側が取り込んで渡す（試験で画像のファイルを読み込まずに済むように）。
 */
import type { Metadata } from 'next';
import { isLandingAppOrigin } from '@/components/landing/landingOrigin';

export const SITE_NAME = 'KoKoどこ？';
export const LANDING_TITLE = 'KoKoどこ？｜QR を読むと、現在地つきの地図と AI の案内がひらく';
export const LANDING_DESCRIPTION =
  '施設に貼った QR コードを読むだけで、現在地つきの地図がひらきます。行きたい場所は AI にふだんの言葉で聞けます。お祭りや展示会など、数日や 1 日だけの会場にも向いています。アプリの導入もログインも要りません。';
export const LANDING_IMAGE_ALT = 'KoKoどこ？ のロゴと、番号のピンが立った施設の地図';

/** 取り込んだ画像（next の StaticImageData）のうち、使う項目だけ */
export interface LandingImage {
  src: string;
  width: number;
  height: number;
}

export function buildLandingMetadata(appOrigin: string | undefined, image: LandingImage): Metadata {
  const base: Metadata = { title: LANDING_TITLE, description: LANDING_DESCRIPTION };
  if (appOrigin === undefined || !isLandingAppOrigin(appOrigin)) return base;

  // isLandingAppOrigin を通った値は「パスも末尾スラッシュも無い origin」なので、そのまま基点にできる
  const pageUrl = `${appOrigin}/`;
  const imageUrl = new URL(image.src, pageUrl).toString();
  const images = [{ url: imageUrl, width: image.width, height: image.height, alt: LANDING_IMAGE_ALT }];
  return {
    ...base,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      locale: 'ja_JP',
      url: pageUrl,
      title: LANDING_TITLE,
      description: LANDING_DESCRIPTION,
      images,
    },
    twitter: {
      card: 'summary_large_image',
      title: LANDING_TITLE,
      description: LANDING_DESCRIPTION,
      images: [imageUrl],
    },
  };
}
