import { expect, type Locator } from '@playwright/test';

/**
 * 要素を React が引き継ぐ（hydration）まで待つ。
 *
 * 引き継ぐ前の入力欄に文字を入れても、引き継いだあとの描画で消える（または、ブラウザー標準のフォーム送信になる）。
 * React は引き継いだ要素に、内部の記録（__reactProps$ で始まる名前の項目）を付けるので、それが付くのを待てば、
 * 入力のやり直しに頼らず、1 回の入力で確実に状態へ届く。
 */
export async function waitForHydration(target: Locator): Promise<void> {
  await expect
    .poll(() => target.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps$'))), {
      message: 'React が要素を引き継ぐのを待つ',
      timeout: 30_000,
    })
    .toBe(true);
}
