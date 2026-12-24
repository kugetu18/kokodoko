import { expect, test, type Locator, type Page } from '@playwright/test';
import { waitForHydration } from './support/hydration';
import { seedVenue, SPOT_NAME } from './support/seed';

const LABELS_API_PATH = '/api/admin/label-catalog';
const FREE_BADGE = '自由';

// この試験が足した定番のラベルの番号を集める入れ物。応答を読み終える前に試験が終わることもあるので、Promise のまま持つ
let addedIds: Promise<string | null>[] = [];

// 足したときの応答から番号を控える。画面を操作する前に呼ぶ（足した直後に試験が落ちても、片付けられるようにするため）
function recordAddedIds(page: Page): void {
  page.on('response', (response) => {
    if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== LABELS_API_PATH) return;
    addedIds.push(
      response
        .json()
        .then((body: { label?: { id?: string } }) => body.label?.id ?? null)
        .catch(() => null),
    );
  });
}

// 選択中のラベルのチップ。削除ボタン（名前は「ラベル名 を削除」）から親の枠をたどる
function chipOf(page: Page, label: string): Locator {
  return page.getByRole('button', { name: `${label} を削除` }).locator('xpath=..');
}

// エリアの編集画面を開き、投入済みのスポットを編集で開く
async function openSpotEditor(page: Page, areaId: string): Promise<void> {
  await page.goto(`/admin/areas/${areaId}`);
  const editButton = page.getByRole('listitem').filter({ hasText: SPOT_NAME }).getByRole('button', { name: '編集' });
  await expect(editButton).toBeVisible();
  await waitForHydration(editButton);
  await editButton.click();
  await expect(page.getByText(`編集中: ${SPOT_NAME}`)).toBeVisible();
}

// 定番のラベルを管理画面で足し、スポットで使い、消すまでの流れ
test.describe('定番のラベルを足す・使う・消す', () => {
  // 管理画面は PC の幅で使う作りなので、幅を広げる
  test.use({ viewport: { width: 1280, height: 900 } });

  // 開発サーバーは、初めて開く画面を組み立てた直後に、共通の script（webpack.js）をもう一度書き直す。ブラウザーの読み込みが
  // 重なると空の script が返り、React が動き始めないまま止まる。先に 1 回要求して、書き直しまで終わらせておく
  test.beforeEach(async ({ request }) => {
    expect((await request.get('/admin/labels')).ok()).toBe(true);
  });

  // 足したラベルは全エリアに効き、サーバーはほかの試験と共有するので、途中で落ちても必ず消す
  test.afterEach(async ({ request }) => {
    const ids = await Promise.all(addedIds);
    addedIds = [];
    for (const id of ids) {
      if (id === null) continue;
      const response = await request.delete(`${LABELS_API_PATH}/${id}`);
      // 試験の中でもう消していれば 404 になる
      expect([200, 404]).toContain(response.status());
    }
  });

  test('足すとスポットの編集で選べて印が付かず、消すと同じスポットに「自由」の印が付く', async ({ page, request }) => {
    recordAddedIds(page);
    const venue = await seedVenue(request);
    // 定番は全エリアで共通なので、試験のたびに違う名前にする
    const label = `試験で足す定番 ${Date.now()}`;

    // 定番に足す
    await page.goto('/admin/labels');
    const nameInput = page.getByRole('textbox', { name: /^名前/ });
    await waitForHydration(nameInput);
    await nameInput.fill(label);
    await page.getByRole('combobox', { name: 'タブ' }).selectOption({ label: '設備' });
    await page.getByRole('button', { name: '足す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(`「${label}」を足しました`);
    const deleteButton = page.getByRole('button', { name: `「${label}」を消す` });
    const row = page.getByRole('listitem').filter({ has: deleteButton });
    await expect(row).toContainText('スポット 0 か所');

    // スポットの編集で、設備のタブ（最初に開くタブ）のボタンから選ぶ。印は付かない
    await openSpotEditor(page, venue.areaId);
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(chipOf(page, label)).toBeVisible();
    await expect(chipOf(page, label).getByText(FREE_BADGE, { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '変更を保存' }).click();
    await expect(page.getByText(`編集中: ${SPOT_NAME}`)).toHaveCount(0);

    // 付いている数を見せる確かめに答えて、定番から消す
    await page.goto('/admin/labels');
    await expect(row).toContainText('スポット 1 か所');
    await waitForHydration(deleteButton);
    let confirmMessage = '';
    page.once('dialog', async (dialog) => {
      confirmMessage = dialog.message();
      await dialog.accept();
    });
    await deleteButton.click();
    await expect(deleteButton).toHaveCount(0);
    expect(confirmMessage).toContain('1 か所のスポットに付いています');

    // スポットのラベルは残り、「自由」の印が付く
    await openSpotEditor(page, venue.areaId);
    await expect(chipOf(page, label)).toBeVisible();
    await expect(chipOf(page, label).getByText(FREE_BADGE, { exact: true })).toBeVisible();
  });

  test('消した後、一覧の読み直しが終わるまで、別の行とフォームのボタンを押せない', async ({ page, request }) => {
    // 2 つ足しておく。画面を通さないので、番号はここで控える
    const names = ['先', '後'].map((order) => `試験の${order}の定番 ${Date.now()}`);
    for (const value of names) {
      const response = await request.post(LABELS_API_PATH, { data: { value, layer: 'equipment' } });
      const { label } = (await response.json()) as { label: { id: string } };
      addedIds.push(Promise.resolve(label.id));
    }
    await page.goto('/admin/labels');
    const [firstDelete, secondDelete] = names.map((name) => page.getByRole('button', { name: `「${name}」を消す` }));
    const addButton = page.getByRole('button', { name: '足す', exact: true });
    await waitForHydration(firstDelete);
    await expect(secondDelete).toBeEnabled();

    // 一覧の読み直し（画面の中身だけを取り直す要求）を、合図するまで止める
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.pathname === '/admin/labels',
      async (route) => {
        await released;
        await route.continue();
      },
    );
    const refreshRequest = page.waitForRequest((sent) => new URL(sent.url()).pathname === '/admin/labels');
    page.once('dialog', (dialog) => dialog.accept());
    await firstDelete.click();

    // 消す要求は終わり、読み直しだけが残っている。前の一覧が出ているが、どのボタンも押せない
    await refreshRequest;
    await expect(firstDelete).toBeDisabled();
    await expect(secondDelete).toBeDisabled();
    await expect(addButton).toBeDisabled();

    // 読み直しが終わると、消した行が無くなり、残りは押せる
    release();
    await expect(firstDelete).toHaveCount(0);
    await expect(secondDelete).toBeEnabled();
    await expect(addButton).toBeEnabled();
  });
});
