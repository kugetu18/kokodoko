import { describe, expect, it } from 'vitest';
import { isValidAppOrigin } from '@/lib/auth/config';
import { ANALYTICS_ORIGIN, isAnalyticsEnabled } from './analytics';

const HOST = 'kokodoko.kugetsu.com';

describe('isAnalyticsEnabled', () => {
  it('公開元 URL の設定と Host の両方が本番のときだけ使う', () => {
    expect(isAnalyticsEnabled('https://kokodoko.kugetsu.com', HOST)).toBe(true);
  });

  // 手元・CI は APP_ORIGIN が、デプロイ前の確認用の URL は Host が本番と違う
  it.each<[string, string | undefined, string | null]>([
    ['手元・CI のコンテナ', 'http://localhost:8081', 'localhost:8081'],
    ['手元で、Host だけを本番に偽装', 'http://localhost:8081', HOST],
    ['設定なし', undefined, 'localhost:3000'],
    ['設定なしで、Host だけを本番に偽装', undefined, HOST],
    ['本番の設定で、確認用の URL', ANALYTICS_ORIGIN, 'ci-0000000---app-example.a.run.app'],
    ['本番の設定で、手元の Host', ANALYTICS_ORIGIN, 'localhost:8080'],
    ['本番の設定で、Host が無い', ANALYTICS_ORIGIN, null],
    ['本番の設定で、Host が空', ANALYTICS_ORIGIN, ''],
    ['本番の設定で、本番の名前を含むだけの Host', ANALYTICS_ORIGIN, `${HOST}.evil.example`],
    ['本番の設定で、本番の配下の Host', ANALYTICS_ORIGIN, `www.${HOST}`],
    ['http の公開元 URL', 'http://kokodoko.kugetsu.com', HOST],
    ['末尾にスラッシュのある公開元 URL', `${ANALYTICS_ORIGIN}/`, HOST],
  ])('どちらかが違えば使わない: %s', (_label, appOrigin, host) => {
    expect(isAnalyticsEnabled(appOrigin, host)).toBe(false);
  });

  // 公開元 URL として受け付けない形の定数だと、本番の設定と一致することがなく、計測が始まらない
  it('本番の公開元 URL の定数は、APP_ORIGIN として正しい形', () => {
    expect(isValidAppOrigin(ANALYTICS_ORIGIN)).toBe(true);
  });
});
