import { expect, test, type Page } from '@playwright/test';
import { waitForHydration } from './support/hydration';
import { seedVenue, type SeededVenue } from './support/seed';

const QUESTION = '展示室はどこですか';
const CLOSED_MESSAGE = 'ただいまチャットは休止中です。';

// 来館者画面を開き、質問を 1 つ送る。AI は呼ばないので、/api/chat は呼び出しの順に決まった応答を返す
// （応答の数を超えて呼ばれたら、試験を落とす）。送った回数は、返り値の関数で読む
async function openVisitor(
  page: Page,
  venue: SeededVenue,
  responses: Array<{ status: number; contentType: string; body: string }>,
): Promise<{ sentCount: () => number }> {
  let sent = 0;
  await page.route('**/api/chat', async (route) => {
    const response = responses[sent];
    sent += 1;
    // 応答が足りないときに試験の中で例外を出すと、要求が応答されないまま止まるので、失敗の応答で返して数で検出する
    await route.fulfill(response ?? { status: 599, contentType: 'text/plain', body: 'unexpected' });
  });
  await page.goto(`/g/${venue.anchor.id}`);
  return { sentCount: () => sent };
}

// 質問の入力欄に入れて Enter で送る。React が引き継ぐ（hydration）のを待ってから入れるので、1 回で確実に届く
async function ask(page: Page, inputLabel: string): Promise<void> {
  const input = page.getByLabel(inputLabel);
  await expect(input).toBeVisible();
  await waitForHydration(input);
  await input.fill(QUESTION);
  await input.press('Enter');
}

// 休止中（503）のときの見出しとお知らせの、ふつうの流れ以外の確かめ。
// ふつうの流れ（休止中の見出しへの差し替え、500 では差し替えない）は visitor-chat.spec.ts にある
test.describe('チャットが休止中のときの来館者画面', () => {
  test('休止中のあと、検索を閉じて質問し直して成功すると、お知らせが消えて件数の見出しになる', async ({ page, request }) => {
    const venue = await seedVenue(request);
    // 1 回目は休止中、2 回目は成功
    const chat = await openVisitor(page, venue, [
      { status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: CLOSED_MESSAGE }) },
      {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, text: `${venue.spot.name}はこちらです。`, citations: [], spotIds: [venue.spot.id] }),
      },
    ]);

    await ask(page, '施設についての質問');
    await expect(page.getByText(CLOSED_MESSAGE)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'いまは質問を受け付けていません' })).toBeVisible();

    // 検索の「×」で入力に戻り、もう一度質問する
    await page.getByRole('button', { name: '検索をクリア', exact: true }).click();
    await ask(page, '施設についての質問');

    await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible();
    await expect(page.getByText(CLOSED_MESSAGE)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'いまは質問を受け付けていません' })).toHaveCount(0);
    expect(chat.sentCount()).toBe(2);
  });

  test('本文が JSON でない 503（手前の基盤が返した失敗）は、休止中のお知らせにしない', async ({ page, request }) => {
    const venue = await seedVenue(request);
    const chat = await openVisitor(page, venue, [{ status: 503, contentType: 'text/html', body: '<html>Service Unavailable</html>' }]);

    await ask(page, '施設についての質問');

    // 読み取れなかったときの文が出て、見出しは質問を誘う文のまま
    await expect(page.getByText('応答を読み取れませんでした。時間をおいて、もう一度お試しください。')).toBeVisible();
    await expect(page.getByRole('heading', { name: '気になることを聞いてみてください' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'いまは質問を受け付けていません' })).toHaveCount(0);
    expect(chat.sentCount()).toBe(1);
  });

  // 画面の言語が英語のとき（端末の言語の設定が英語）は、見出しもお知らせも英語になる。
  // サーバーの文は日本語なので、英語の画面では使わず、状態の番号から決めた英語の文を出す
  test.describe('英語の画面', () => {
    test.use({ locale: 'en-US' });

    test('休止中（503）のとき、英語の見出しとお知らせが出る', async ({ page, request }) => {
      const venue = await seedVenue(request);
      await openVisitor(page, venue, [
        { status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: CLOSED_MESSAGE }) },
      ]);

      await ask(page, 'Ask about this facility');

      await expect(page.getByRole('heading', { name: "We're not taking questions right now" })).toBeVisible();
      await expect(page.getByText('Chat is currently unavailable.')).toBeVisible();
      // サーバーの日本語の文は出さない
      await expect(page.getByText(CLOSED_MESSAGE)).toHaveCount(0);
    });
  });
});
