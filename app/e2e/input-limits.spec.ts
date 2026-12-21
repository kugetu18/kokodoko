import { expect, test } from '@playwright/test';
import { waitForHydration } from './support/hydration';
import { seedVenue } from './support/seed';

// 入力欄の上限。どれもサーバー側の検証と同じ値にそろえてある。
// 値は画面の入力欄の maxLength と合わせるための固定値なので、変えたときは試験も合わせて直す
// （管理画面は adminInput.ts、来館者画面の質問は chat/constants.ts の上限）
const FALLBACK_MESSAGE_LIMIT = 200;
const SPOT_URL_LIMIT = 2_000;
const VISITOR_QUESTION_LIMIT = 500;

// 上限を少し超える長さの文字列を作る（全角の文字で、半角との数え間違いを避ける）
function overLimit(limit: number): string {
  return 'あ'.repeat(limit + 25);
}

// 入力欄に、上限を超える長さを入れたときの確かめ。
// 1) 上限ちょうどまでは入る（上限が小さすぎない）
// 2) 上限を超えて入れようとしても、長さは上限のまま（超えた分は入らない）
// 3) 上限に達したあとに 1 文字を打っても、長さは上限のまま（貼り付けだけでなく、打つ操作でも止まる）
test.describe('入力欄の文字数の上限', () => {
  test('答えられないときに返す文は、200 文字を超えて入らない', async ({ page, request }) => {
    const venue = await seedVenue(request);
    await page.goto(`/admin/areas/${venue.areaId}`);

    const field = page.getByPlaceholder('例: 詳細はインフォメーションカウンターでご確認ください');
    await expect(field).toBeVisible();
    await waitForHydration(field);

    // 上限を超える長さを入れる（入れたあとの長さが、入れた長さではなく上限になる）
    await field.fill(overLimit(FALLBACK_MESSAGE_LIMIT));
    await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => el.value.length)).toBe(FALLBACK_MESSAGE_LIMIT);

    // 上限に達したあとの 1 文字は入らない
    await field.press('End');
    await page.keyboard.type('い');
    await expect(field).toHaveValue('あ'.repeat(FALLBACK_MESSAGE_LIMIT));
  });

  test('スポットの公式ページ URL は、2000 文字を超えて入らない', async ({ page, request }) => {
    const venue = await seedVenue(request);
    await page.goto(`/admin/areas/${venue.areaId}`);

    const field = page.getByPlaceholder('https://example.com/restaurant');
    await expect(field).toBeVisible();
    await waitForHydration(field);

    // 上限を超える長さを入れる
    await field.fill(overLimit(SPOT_URL_LIMIT));
    await expect.poll(() => field.evaluate((el: HTMLInputElement) => el.value.length)).toBe(SPOT_URL_LIMIT);

    // 上限に達したあとの 1 文字は入らない
    await field.press('End');
    await page.keyboard.type('い');
    await expect(field).toHaveValue('あ'.repeat(SPOT_URL_LIMIT));
  });

  test('来館者画面の質問は、500 文字を超えて入らない', async ({ page, request }) => {
    const venue = await seedVenue(request);
    await page.goto(`/g/${venue.anchor.id}`);

    const field = page.getByLabel('施設についての質問');
    await expect(field).toBeVisible();
    await waitForHydration(field);

    // 上限を超える長さを入れる（送信はしないので、AI にも /api/chat にも届かない）
    await field.fill(overLimit(VISITOR_QUESTION_LIMIT));
    await expect.poll(() => field.evaluate((el: HTMLInputElement) => el.value.length)).toBe(VISITOR_QUESTION_LIMIT);

    // 上限に達したあとの 1 文字は入らない
    await field.press('End');
    await page.keyboard.type('い');
    await expect(field).toHaveValue('あ'.repeat(VISITOR_QUESTION_LIMIT));
  });
});
