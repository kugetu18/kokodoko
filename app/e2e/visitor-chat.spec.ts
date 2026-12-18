import { expect, test } from '@playwright/test';
import { seedVenue } from './support/seed';

const QUESTION = '展示室はどこですか';

test('QR の行き先の来館者画面で質問を送ると、地図にピンが出る', async ({ page, request }) => {
  const venue = await seedVenue(request);

  // 画面が /api/chat に送った本文を控え、AI は呼ばずに固定の成功応答を返す。
  // 照合は route の中ではなく試験の本体で行う（route の中で例外が出ると、要求が応答されないまま止まり、原因が見えなくなるため）
  const sentBodies: unknown[] = [];
  await page.route('**/api/chat', async (route) => {
    sentBodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: {
        success: true,
        text: `${venue.spot.name}はこちらです。`,
        citations: [],
        spotIds: [venue.spot.id],
      },
    });
  });

  await page.goto(`/g/${venue.anchor.id}`);

  // 地図の画像（代替テキストはエリア名）が届いて、描画できる大きさで読み込まれている
  const mapImage = page.getByRole('img', { name: venue.areaName });
  await expect(mapImage).toBeVisible();
  await expect.poll(() => mapImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  const input = page.getByLabel('施設についての質問');
  await expect(input).toBeVisible();

  // 送るボタンは画面に出ない作りなので、Enter で送る。
  // 画面を React が引き継ぐ（hydration）前だと、入力した文字が消える、またはブラウザー標準のフォーム送信（ページの読み直し）になり、
  // 質問は送られない。そこで、件数の見出しが出るまで「入力して送る」をやり直す。
  // 質問が送られたあとは、やり直しでも送り直さず、見出しが出るのを待つだけにする（二重に送る不具合を見逃さないため）
  await expect(async () => {
    if (sentBodies.length === 0) {
      await input.fill(QUESTION);
      await input.press('Enter');
    }
    await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  // ピン（aria-label は「番号. スポット名」）とスポットのチップが出る（件数の見出しは上で確かめ済み）
  const pinLabel = `1. ${venue.spot.name}`;
  // 地図のピンは div で、同じ文言の aria-label がチップ（button）にもあるので、要素の種類で分ける
  await expect(page.locator(`div[aria-label="${pinLabel}"]`)).toBeVisible();
  await expect(page.getByRole('button', { name: pinLabel, exact: true })).toBeVisible();

  // 画面が送った本文は、質問・エリア・現在地（アンカーの ID だけ）の 3 つ
  expect(sentBodies).toEqual([{ message: QUESTION, areaId: venue.areaId, anchor: { id: venue.anchor.id } }]);
});
