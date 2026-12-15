import { describe, expect, it } from 'vitest';
import { shouldReadAnchor } from './anchorIdShape';

describe('shouldReadAnchor', () => {
  // デプロイ後の確認と CI の確認は、実在しない ID で開いてデータ保存まで届くことを確かめている。
  // この 2 つが読み取りまで進まないと、確認が「見つからない」を DB に届かないまま返してしまう
  it.each(['deploy-smoke-nonexistent-anchor', 'ci-probe-nonexistent-anchor'])(
    '確認の手順が使う ID（%s）は読み取りまで進む',
    (id) => {
      expect(shouldReadAnchor(id)).toBe(true);
    },
  );

  it.each(['anchor_m1abc23xyz9', 'a', 'A-b_c9', 'x'.repeat(64)])('採番の形・64 文字までの ID（%j）は読む', (id) => {
    expect(shouldReadAnchor(id)).toBe(true);
  });

  // パスの区切りを含む値・先頭の記号・長すぎる値・空は、読まずに「見つからない」にする
  it.each(['', 'a/b', 'anchorPoints/x/y', '..', '.', '_x', '-x', 'a b', 'a%2Fb', 'x'.repeat(65)])(
    '%j は読まない',
    (id) => {
      expect(shouldReadAnchor(id)).toBe(false);
    },
  );
});
