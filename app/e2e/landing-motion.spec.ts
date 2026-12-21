import { expect, test, type Page } from '@playwright/test';

// 紹介ページで動いている CSS の動き（キーフレーム）の種類。名前は CSS Modules が書き換える（先頭や末尾に印が付く）ので、
// 名前に含まれる語で見分ける。キーは試験の報告に出す呼び名
const MOTION_KINDS: Record<string, RegExp> = {
  背景の丸の浮き: /bubble-float/,
  カードの浮き上がり: /(^|[^a-z-])rise([^a-z-]|$)/,
  質問の文字の出現: /demo-type/,
  入力中の縦線の点滅: /demo-caret/,
  ピン1の出入り: /demo-pin-1/,
  ピン2の出入り: /demo-pin-2/,
  答えのカードの上昇: /demo-answer/,
  ロゴの跳ね: /logo-motion/,
  // 来館者画面と共通の部品（番号のピン・現在地のピン）の動き。見本の中でも動く
  番号のピンの出現: /^pin-appear$/,
  現在地のピンの点滅: /^pin-dot-blink$/,
};

// ページ内のすべての要素から、いま当たっている動きの名前（computed の animation-name）を集める。
// 動きの途中の時刻に左右されないよう、動いている最中の値ではなく、設定されている名前を見る
async function activeAnimationNames(page: Page): Promise<string[]> {
  const names = await page.evaluate(() => {
    const found = new Set<string>();
    for (const el of document.querySelectorAll('*')) {
      for (const name of getComputedStyle(el).animationName.split(',')) {
        const trimmed = name.trim();
        if (trimmed !== '' && trimmed !== 'none') found.add(trimmed);
      }
    }
    return [...found];
  });
  return names.sort();
}

// 見本が見えるところまで開く（最初の描画が終わり、見本の枠が出ている）
async function openLanding(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('figure')).toBeVisible();
}

// 「動きを減らす」設定が無い（通常の）ブラウザーでの対照。
// 設定の有無で試験が通る・通らないが分かれることを示し、動きが元から無くて通る（空振り）のを防ぐ
test.describe('通常の設定では、紹介ページの見本は動く', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('見本とページの 10 種の動き（紹介ページ専用の 8 種と、ピンの共通の 2 種）がそれぞれ当たっている', async ({ page }) => {
    await openLanding(page);
    const names = await activeAnimationNames(page);
    for (const [kind, pattern] of Object.entries(MOTION_KINDS)) {
      expect(names.some((name) => pattern.test(name)), `${kind} の動きが当たっていない（当たっている動き: ${names.join(', ')}）`).toBe(true);
    }
  });
});

// 端末の「動きを減らす」設定が有効なとき、紹介ページの動きがすべて止まり、見本は最後の場面のまま止まる
test.describe('「動きを減らす」設定のとき、紹介ページの見本の動きが止まる', () => {
  test.use({ reducedMotion: 'reduce' });

  test('どの要素にも動きが当たらない', async ({ page }) => {
    await openLanding(page);
    // どの動きも当たっていない（空の配列と比べるので、残っていれば名前が差分に出る）
    expect(await activeAnimationNames(page)).toEqual([]);
    // 設定が画面に届いていることの確認（試験の土台が設定を外していないか）
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  });

  test('見本は最後の場面で止まる（質問が入力済み・ピンが立つ・答えのカードが出ている）', async ({ page }) => {
    await openLanding(page);
    // 見本の枠（スマートフォンの形）。読み上げからは外れた飾りなので、枠の位置で探す
    const phone = page.locator('figure > div').first();
    const phoneBox = await phone.boundingBox();
    expect(phoneBox).not.toBeNull();

    // 質問は全部の文字が出ている（動きがあると、最初は幅 0 で文字が切れている）
    const question = phone.getByText('トイレはどこ？', { exact: true });
    await expect(question).toBeVisible();
    const clipped = await question.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.clientWidth === 0);
    expect(clipped).toBe(false);

    // 答えのカードは、枠の中に上がっている（動きがあると、最初は枠の下に隠れている）
    const lead = phone.getByText('近いトイレは 2 か所です。', { exact: true });
    await expect(lead).toBeVisible();
    const leadBox = await lead.boundingBox();
    expect(leadBox).not.toBeNull();
    expect(leadBox!.y + leadBox!.height).toBeLessThanOrEqual(phoneBox!.y + phoneBox!.height);

    // 番号のピン（地図の上の数字）は 2 つとも見えている。祖先の透明度をかけ合わせて、消えていないことを確かめる
    for (const number of ['1', '2']) {
      const pinNumber = phone.locator('svg text', { hasText: new RegExp(`^${number}$`) }).first();
      await expect(pinNumber).toBeVisible();
      const opacity = await pinNumber.evaluate((el) => {
        let product = 1;
        for (let node: Element | null = el; node !== null; node = node.parentElement) {
          product *= Number(getComputedStyle(node).opacity);
        }
        return product;
      });
      expect(opacity).toBeGreaterThan(0.8);
    }
  });
});
