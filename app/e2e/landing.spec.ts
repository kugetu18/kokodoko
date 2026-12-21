import { expect, test } from '@playwright/test';

// フッターの GitHub のリンク先（公開リポジトリのトップ）。紹介ページの設定値と同じ。
// 変えるときは、設定値・プライバシーポリシーの問い合わせ先と一緒に、この試験も直す
const GITHUB_URL = 'https://github.com/kugetu18/kokodoko';
// 動く見本の入口の添え書き
const DEMO_NOTE = 'デモの AI の応答は、費用を抑えるため、ふだんは止めています。';

// 紹介ページ（/）のボタンとリンクが、正しい行き先・開き方で出ていることの確かめ。
// データも AI も使わない固定のページなので、保存先の用意は要らない
test.describe('紹介ページのボタンとリンク', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  // デモの画面をひらくボタンは、ページ全体で 1 つだけ。最初の節にあり、動く見本の節には置かない
  test('「デモの画面をひらく」のボタンは 1 つだけで、デモの来館者画面を指す', async ({ page }) => {
    // 文言が違っても、来館者画面（/g/<ID>）へ行くリンクが 2 つに増えれば気づけるよう、行き先でも数える
    await expect(page.locator('a[href^="/g/"]')).toHaveCount(1);
    const button = page.getByRole('link', { name: /デモの画面をひらく/ });
    await expect(button).toHaveCount(1);
    await expect(button).toBeVisible();
    // 行き先は /g/<アンカーの ID>。ID は英数字・下線・ハイフンだけで 64 文字まで
    await expect(button).toHaveAttribute('href', /^\/g\/[A-Za-z0-9_-]{1,64}$/);

    // ボタンは最初の節（ページの先頭の節）にあり、動く見本の節には、来館者画面へのリンクが無い
    await expect(page.locator('main > section').first().getByRole('link', { name: /デモの画面をひらく/ })).toHaveCount(1);
    await expect(page.locator('section[aria-labelledby="demo-heading"]').locator('a[href^="/g/"]')).toHaveCount(0);
  });

  // 添え書きは、ボタンの理由づけ。1 つだけ、ボタンの直後に、同じ囲みの中で出る
  test('デモの添え書きは 1 つだけで、ボタンと同じ囲みの中のボタンの後ろにある', async ({ page }) => {
    const button = page.getByRole('link', { name: /デモの画面をひらく/ });
    const note = page.getByText(DEMO_NOTE, { exact: true });
    await expect(note).toHaveCount(1);
    await expect(note).toBeVisible();

    // 添え書きは、ボタンの後ろに並ぶ兄弟の要素（同じ囲み。ボタンが出ないときは一緒に出ない作り）
    await expect(button.locator('xpath=following-sibling::p')).toHaveText(DEMO_NOTE);

    // 画面の上でも、添え書きはボタンの下にある
    const buttonBox = await button.boundingBox();
    const noteBox = await note.boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(noteBox).not.toBeNull();
    expect(noteBox!.y).toBeGreaterThan(buttonBox!.y + buttonBox!.height - 1);

    // 止めている理由を述べる文に改めたので、古い言い回し（休止中のことがある）は残らない
    await expect(page.getByText('休止中のことがあります')).toHaveCount(0);
  });

  // フッターのリンク。外へ出るリンクは、新しいタブで開き、開いた先から元のページを操作できないようにする
  test('フッターの GitHub のリンクは、リポジトリのトップを新しいタブで開く', async ({ page }) => {
    const link = page.getByRole('navigation', { name: 'フッター' }).getByRole('link', { name: 'GitHub' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', GITHUB_URL);
    await expect(link).toHaveAttribute('target', '_blank');
    // rel は noopener と noreferrer の両方（順序や空白に左右されないよう、語で確かめる）
    await expect(link).toHaveAttribute('rel', /(?=.*\bnoopener\b)(?=.*\bnoreferrer\b)/);
  });

  test('フッターのほかのリンクの行き先', async ({ page }) => {
    const footerNav = page.getByRole('navigation', { name: 'フッター' });
    // 同じ画面の中へ行くリンクは、新しいタブにしない
    await expect(footerNav.getByRole('link', { name: 'プライバシーポリシー' })).toHaveAttribute('href', '/privacy');
    await expect(footerNav.getByRole('link', { name: '管理者ログイン' })).toHaveAttribute('href', '/admin');
    await expect(footerNav.locator('a:not([target="_blank"])')).toHaveCount(2);

    // 書体のライセンスのリンクは外へ出るので、新しいタブで開く
    const fontLicense = page.getByRole('link', { name: /Zen Maru Gothic/ });
    await expect(fontLicense).toHaveAttribute('href', 'https://openfontlicense.org/');
    await expect(fontLicense).toHaveAttribute('target', '_blank');
    await expect(fontLicense).toHaveAttribute('rel', /(?=.*\bnoopener\b)(?=.*\bnoreferrer\b)/);
  });
});
