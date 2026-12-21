import { expect, test, type Locator, type Page } from '@playwright/test';
import { waitForHydration } from './support/hydration';
import { seedVenue } from './support/seed';

const FREE_LABEL = '夜の写真映え';
// 一覧に載っている定番のラベル（設備の層。最初に開くタブ）
const CATALOG_LABEL = 'トイレ';
const FREE_BADGE = '自由';

// 選択中のラベルのチップ。チップは「バッジ（自由のときだけ）・ラベル名・削除ボタン」を 1 つの枠に持つので、
// 削除ボタン（名前は「ラベル名 を削除」）から親の枠をたどる
function chipOf(page: Page, label: string): Locator {
  return page.getByRole('button', { name: `${label} を削除` }).locator('xpath=..');
}

// 自由ラベルを入れる欄（スポットの編集フォームの中）。入力欄に紐づいた名前が無いので、例の文言で探す
function freeLabelInput(page: Page): Locator {
  return page.getByPlaceholder('例: ○○祭限定、キリン、夜の写真映え');
}

// 管理画面のスポットのラベルのチップで、一覧に無い語（自由ラベル）にだけ「自由」の印が付くことの確かめ
test.describe('スポットのラベルの印「自由」', () => {
  // 管理画面は PC の幅で使う作り。試験の既定のスマートフォンの幅（md 未満）だと、フォームの領域が一覧に重なって
  // 一覧の「編集」を押せないので、md 以上の幅にする
  test.use({ viewport: { width: 1280, height: 900 } });

  test('自由ラベルを足すと「自由」の印付きのチップが出て、定番のラベルには印が付かない', async ({ page, request }) => {
    const venue = await seedVenue(request);
    await page.goto(`/admin/areas/${venue.areaId}`);

    const input = freeLabelInput(page);
    await expect(input).toBeVisible();
    await waitForHydration(input);

    // 自由ラベルを Enter で足す。チップに印「自由」が付く
    await input.fill(FREE_LABEL);
    await input.press('Enter');
    const freeChip = chipOf(page, FREE_LABEL);
    await expect(freeChip).toBeVisible();
    await expect(freeChip.getByText(FREE_BADGE, { exact: true })).toBeVisible();
    // 足した欄は空に戻る（続けて次のラベルを入れられる）
    await expect(input).toHaveValue('');

    // 一覧の定番のラベルを選ぶ。チップは出るが、印は付かない
    await page.getByRole('button', { name: CATALOG_LABEL, exact: true }).click();
    const catalogChip = chipOf(page, CATALOG_LABEL);
    await expect(catalogChip).toBeVisible();
    await expect(catalogChip.getByText(FREE_BADGE, { exact: true })).toHaveCount(0);

    // 選択中の欄で、印「自由」は自由ラベルの 1 つだけ（説明文の「自由ラベル」とは文字列全体が違うので数えない）
    await expect(page.getByText(FREE_BADGE, { exact: true })).toHaveCount(1);
  });

  test('保存済みのスポットを編集で開くと、自由ラベルだけに「自由」の印が付く', async ({ page, request }) => {
    const venue = await seedVenue(request);

    // 定番のラベル（展示）と自由ラベルを 1 つずつ持つスポットを、管理 API で足す。
    // 画面から保存する流れではなく、保存済みの値が編集の画面に出ることを確かめるため
    const response = await request.post('/api/spots', {
      data: { areaId: venue.areaId, name: '自由ラベルのあるスポット', labels: ['展示', FREE_LABEL], position: { x: 0.3, y: 0.3 } },
    });
    expect(response.ok()).toBe(true);

    await page.goto(`/admin/areas/${venue.areaId}`);

    // 一覧の行の「編集」を押すと、そのスポットのラベルがチップで出る。
    // React が引き継ぐ（hydration）前に押しても何も起きないので、引き継ぎを待ってから押す
    const row = page.getByRole('listitem').filter({ hasText: '自由ラベルのあるスポット' });
    const editButton = row.getByRole('button', { name: '編集' });
    await expect(editButton).toBeVisible();
    await waitForHydration(editButton);
    await editButton.click();

    const freeChip = chipOf(page, FREE_LABEL);
    await expect(freeChip).toBeVisible();
    await expect(freeChip.getByText(FREE_BADGE, { exact: true })).toBeVisible();

    const catalogChip = chipOf(page, '展示');
    await expect(catalogChip).toBeVisible();
    await expect(catalogChip.getByText(FREE_BADGE, { exact: true })).toHaveCount(0);
  });
});
