/**
 * 開発・テスト専用の実装を、本番（NODE_ENV=production）で選べないようにする検査。
 *
 * 各 index.ts のファクトリ（switch の `case 'memory'`）が呼ぶ。env.ts は import しない
 * （セレクタの値域を知っているのは各 index.ts だけ）。
 * `next build` も NODE_ENV=production だが、取得関数を呼ばないので影響しない。
 */
export function assertDevOnlySelection(
  variable: string,
  value: string,
  productionAlternative: string,
): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `${variable}=${value} は開発・テスト専用で、本番（NODE_ENV=production）では選べません。${productionAlternative} を指定してください。`,
    );
  }
}
