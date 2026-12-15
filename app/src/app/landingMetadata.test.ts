import { describe, expect, it } from 'vitest';
import {
  LANDING_DESCRIPTION,
  LANDING_IMAGE_ALT,
  LANDING_TITLE,
  SITE_NAME,
  buildLandingMetadata,
} from './landingMetadata';

// 取り込んだ画像の形（next の StaticImageData の src・width・height）を真似た値
const IMAGE = { src: '/_next/static/media/og-image.abc123.png', width: 1200, height: 630 };

describe('buildLandingMetadata（正しい APP_ORIGIN）', () => {
  // https の公開元から、ページと画像の URL を完全な形で作る
  it('https の origin から、正規の URL・SNS 用の URL・画像の URL を完全な形で作る', () => {
    const meta = buildLandingMetadata('https://app.example.com', IMAGE);
    expect(meta.title).toBe(LANDING_TITLE);
    expect(meta.description).toBe(LANDING_DESCRIPTION);
    expect(meta.alternates).toEqual({ canonical: 'https://app.example.com/' });
    expect(meta.openGraph).toEqual({
      type: 'website',
      siteName: SITE_NAME,
      locale: 'ja_JP',
      url: 'https://app.example.com/',
      title: LANDING_TITLE,
      description: LANDING_DESCRIPTION,
      images: [
        {
          url: 'https://app.example.com/_next/static/media/og-image.abc123.png',
          width: 1200,
          height: 630,
          alt: LANDING_IMAGE_ALT,
        },
      ],
    });
    expect(meta.twitter).toEqual({
      card: 'summary_large_image',
      title: LANDING_TITLE,
      description: LANDING_DESCRIPTION,
      images: ['https://app.example.com/_next/static/media/og-image.abc123.png'],
    });
  });

  // 手元の確認用のループバックの http（ポート付き）も、そのまま基点にする
  it('ループバックの http（ポート付き）でも完全な形にする', () => {
    const meta = buildLandingMetadata('http://localhost:8081', IMAGE);
    expect(meta.alternates).toEqual({ canonical: 'http://localhost:8081/' });
    expect(meta.openGraph).toMatchObject({
      url: 'http://localhost:8081/',
      images: [{ url: 'http://localhost:8081/_next/static/media/og-image.abc123.png' }],
    });
  });

  // 検索エンジンに載ってよいページなので、noindex を付けない
  it('検索に載せない指定（robots）を付けない', () => {
    expect(buildLandingMetadata('https://app.example.com', IMAGE).robots).toBeUndefined();
  });
});

describe('buildLandingMetadata（APP_ORIGIN が無い・正しくない）', () => {
  // 未設定・不正の値では、題と説明だけを返し、URL を 1 つも出さない
  it.each([
    ['未設定', undefined],
    ['空文字', ''],
    ['http の外部ホスト', 'http://app.example.com'],
    ['末尾スラッシュ', 'https://app.example.com/'],
    ['パス付き', 'https://app.example.com/lp'],
    ['URL でない', 'app.example.com'],
    ['javascript: の URL', 'javascript:alert(1)'],
  ])('%s なら openGraph も canonical も出さない', (_name, origin) => {
    const meta = buildLandingMetadata(origin, IMAGE);
    expect(meta).toEqual({ title: LANDING_TITLE, description: LANDING_DESCRIPTION });
    expect(meta.openGraph).toBeUndefined();
    expect(meta.alternates).toBeUndefined();
    expect(meta.twitter).toBeUndefined();
  });
});
