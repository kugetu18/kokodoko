/**
 * 画面をブラウザーで動かして、CSP（ブラウザーに読み込み・実行を許すものの一覧）の違反が出ないことを確かめる。
 * 記録だけの指定（Report-Only）の違反も、違反として数える。
 *
 * この試験が動かすのは開発サーバー（next dev）なので、検査しているのは開発用に緩めた CSP で、
 * script の eval と、nonce の無い <style> 要素が許されている。本番の指定でだけ起きる違反は、ここでは見つからない。
 */
import { expect, test, type Page, type Response } from '@playwright/test';
import { waitForHydration } from './support/hydration';
import { seedVenue } from './support/seed';

// ブラウザーが違反を知らせるコンソールの文に、共通して含まれる語
const CSP_CONSOLE_PATTERN = /content security policy/i;

interface CspWatch {
  // ページの securitypolicyviolation イベントで届いた違反
  readonly events: string[];
  // コンソールに出た CSP の文
  readonly consoleMessages: string[];
}

// 違反を集め始める。読み込み中の違反も拾うので、ページを開く前に呼ぶ。
// コンソールの文はブラウザーの版で言い回しが変わりうるので、違反のイベントでも集める
async function watchCsp(page: Page): Promise<CspWatch> {
  const watch: CspWatch = { events: [], consoleMessages: [] };
  page.on('console', (message) => {
    if (CSP_CONSOLE_PATTERN.test(message.text())) watch.consoleMessages.push(message.text());
  });
  await page.exposeFunction('reportCspViolation', (detail: string) => {
    watch.events.push(detail);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportCspViolation: (detail: string) => void }).reportCspViolation;
      report(`${event.violatedDirective} ${event.blockedURI} (${event.sourceFile}:${event.lineNumber})`);
    });
  });
  return watch;
}

// CSP のヘッダーが付いていること。付いていなければ違反も出ないので、「違反が無い」だけでは確かめたことにならない
function expectCspHeader(response: Response | null): void {
  const headers = response?.headers() ?? {};
  const csp = headers['content-security-policy'] ?? headers['content-security-policy-report-only'];
  expect(csp).toContain("'nonce-");
}

// 通信が落ち着くのを待ってから、違反が 1 件も無いことを確かめる（違反の知らせは遅れて届くため）
async function expectNoViolations(page: Page, watch: CspWatch): Promise<void> {
  await page.waitForLoadState('networkidle');
  expect(watch.events).toEqual([]);
  expect(watch.consoleMessages).toEqual([]);
}

// 集める仕組みが壊れると、下の試験はすべて素通りするので、わざと違反を起こして拾えることを確かめる
test('CSP の違反を起こすと、違反のイベントとコンソールの両方で拾える', async ({ page }) => {
  const watch = await watchCsp(page);
  expectCspHeader(await page.goto('/privacy'));

  // img-src に data: は無いので違反になる。中身を埋め込んだ画像なので、外への通信は起きない
  await page.evaluate(() => {
    const image = document.createElement('img');
    image.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
    document.body.append(image);
  });

  await expect.poll(() => watch.events).toContainEqual(expect.stringContaining('img-src'));
  await expect.poll(() => watch.consoleMessages.length).toBeGreaterThan(0);
});

// ログインもデータも要らない画面。見出しが出るまで待ち、React の引き継ぎ（hydration）後まで含めて確かめる
test.describe('公開の画面で CSP の違反が出ない', () => {
  const pages = [
    { title: '紹介ページ（/）', path: '/', status: 200 },
    { title: 'プライバシーポリシー', path: '/privacy', status: 200 },
    { title: '存在しない URL の 404 の画面', path: '/e2e-nonexistent-page', status: 404 },
  ];

  for (const { title, path, status } of pages) {
    test(title, async ({ page }) => {
      const watch = await watchCsp(page);
      const response = await page.goto(path);
      expect(response?.status()).toBe(status);
      expectCspHeader(response);

      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toBeVisible();
      await waitForHydration(heading);

      await expectNoViolations(page, watch);
    });
  }
});

// アクセス解析（GA4）は、本番の公開元 URL で開かれたときだけ使う。開発サーバーから計測が送られると、
// 本番の数字に混ざるので、紹介ページがタグを読み込まず、このサーバーの外へ何も要求しないことを確かめる
test('紹介ページは、開発サーバーではアクセス解析を読み込まず、外へ要求を出さない', async ({ page, baseURL }) => {
  const appOrigin = new URL(baseURL ?? '').origin;
  const external: string[] = [];
  // 退行してタグが出たときも本物の計測へ届かないよう、外への要求は数えたうえで止める
  await page.route(
    (url) => /^https?:$/.test(url.protocol) && url.origin !== appOrigin,
    async (route) => {
      external.push(route.request().url());
      await route.abort();
    },
  );

  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy'] ?? '').not.toMatch(/google/);

  // タグは画面の引き継ぎの後に足されるので、引き継ぎと通信が落ち着くまで待つ
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  await waitForHydration(heading);
  await page.waitForLoadState('networkidle');

  await expect(page.locator('script[src*="googletagmanager"], #landing-analytics-bootstrap')).toHaveCount(0);
  expect(external).toEqual([]);
});

// データを入れて開く画面。AI は呼ばず、/api/chat には固定の成功の応答を返す
test.describe('来館者画面と管理画面で CSP の違反が出ない', () => {
  test('来館者画面で質問して、地図にピンが出るまで', async ({ page, request }) => {
    const venue = await seedVenue(request);
    const watch = await watchCsp(page);
    await page.route('**/api/chat', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        json: { success: true, text: `${venue.spot.name}はこちらです。`, citations: [], spotIds: [venue.spot.id] },
      });
    });

    expectCspHeader(await page.goto(`/g/${venue.anchor.id}`));

    // 地図の画像が描けるまで待ってから、質問を送ってピンとチップを出す
    const mapImage = page.getByRole('img', { name: venue.areaName });
    await expect.poll(() => mapImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const input = page.getByLabel('施設についての質問');
    await waitForHydration(input);
    await input.fill('展示室はどこですか');
    await input.press('Enter');
    await expect(page.getByRole('heading', { name: '1 件見つかりました' })).toBeVisible();

    await expectNoViolations(page, watch);
  });

  // 管理画面は PC の幅で使う作りなので、幅を広げる
  test.describe('管理画面', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('エリアの編集画面', async ({ page, request }) => {
      const venue = await seedVenue(request);
      const watch = await watchCsp(page);
      expectCspHeader(await page.goto(`/admin/areas/${venue.areaId}`));

      // 入力欄を React が引き継ぐまで待つ（一覧の読み込みなど、引き継ぎ後の処理は通信が落ち着くまで待つ）
      const field = page.getByPlaceholder('例: 詳細はインフォメーションカウンターでご確認ください');
      await expect(field).toBeVisible();
      await waitForHydration(field);

      await expectNoViolations(page, watch);
    });

    test('定番のラベルの画面', async ({ page }) => {
      const watch = await watchCsp(page);
      expectCspHeader(await page.goto('/admin/labels'));

      // 引き継ぎの後に動く部分も見るため、選び方で変わる入力欄（施設タイプ）を出すところまで動かす
      const layer = page.getByRole('combobox', { name: 'タブ' });
      await expect(layer).toBeVisible();
      await waitForHydration(layer);
      await layer.selectOption({ label: '施設タイプ別' });
      await expect(page.getByRole('combobox', { name: '施設タイプ' })).toBeVisible();

      await expectNoViolations(page, watch);
    });
  });
});

// 画面内だけの切り替え（next/link）では前のページの CSP が残るので、ページ全体を読み込み直して移ることを確かめる
test.describe('プライバシーポリシーからトップへの移動', () => {
  for (const name of ['← トップへ', 'トップへ戻る']) {
    test(`「${name}」を押すと、文書を取り直して / に移る`, async ({ page }) => {
      await page.goto('/privacy');
      const link = page.getByRole('link', { name, exact: true });
      // 引き継ぎの前は、next/link でもふつうのリンクとして全体を読み込むので、引き継ぎを待ってから押す
      await waitForHydration(link);

      // 読み込み直せば消える目印を、今の文書に付けておく
      await page.evaluate(() => {
        (window as unknown as { beforeNavigation: boolean }).beforeNavigation = true;
      });
      // 画面内の切り替えになった退行では文書の要求が出ないので、試験全体の時間切れより先に失敗させる
      const documentResponse = page.waitForResponse(
        (response) => response.request().resourceType() === 'document' && new URL(response.url()).pathname === '/',
        { timeout: 20_000 },
      );
      await link.click();
      await documentResponse;

      await expect(page).toHaveURL('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await page.evaluate(() => 'beforeNavigation' in window)).toBe(false);
    });
  }
});
