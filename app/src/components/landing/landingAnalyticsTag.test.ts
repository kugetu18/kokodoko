import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ANALYTICS_BOOTSTRAP, ANALYTICS_TAG_URL, MEASUREMENT_ID } from './landingAnalyticsTag';

// 起動用の script を実際に動かし、タグが読む一覧（dataLayer）に積まれたものを、積んだ順に返す。通信はしない
function runBootstrap(existing?: unknown[]): unknown[][] {
  const window: { dataLayer?: ArrayLike<unknown>[] } = {};
  if (existing !== undefined) window.dataLayer = [existing];
  runInNewContext(ANALYTICS_BOOTSTRAP, { window });
  return (window.dataLayer ?? []).map((entry) => Array.from(entry));
}

describe('アクセス解析のタグ', () => {
  it('測定 ID は GA4 の形で、タグの URL に入る', () => {
    expect(MEASUREMENT_ID).toMatch(/^G-[A-Z0-9]{10}$/);
    expect(ANALYTICS_TAG_URL).toBe(`https://www.googletagmanager.com/gtm.js?id=${MEASUREMENT_ID}`);
  });

  // 形が正しいだけの別の測定 ID に書き換わると、紹介ページの計測が、別のプロパティ（計測の集計先）へ送られてしまう。
  // 画面にもエラーにも出ず気づきにくいので、定数を読まずに値そのものを書いて固定する。集計先を変えるときだけ、ここも変える
  it('測定 ID とタグの URL は、紹介ページの集計先のものから変わっていない', () => {
    expect(MEASUREMENT_ID).toBe('G-VCFJJVBXWN');
    expect(ANALYTICS_TAG_URL).toBe('https://www.googletagmanager.com/gtm.js?id=G-VCFJJVBXWN');
  });

  // 開始を先に積むと、最初の計測に設定が効かない（Cookie が親のドメイン全体に付き、広告向けの機能も止まらない）
  it('起動用の script は、設定（set）、開始（js）の順に、この 2 つだけを積む', () => {
    expect(runBootstrap().map(([command]) => command)).toEqual(['set', 'js']);
  });

  it('Cookie はこのホストだけに付け、広告向けの 2 つの機能を使わない設定にする', () => {
    const [set] = runBootstrap();
    // 別の実行環境で作られたオブジェクトは型の照合が合わないので、値だけの形に写してから比べる
    expect(JSON.parse(JSON.stringify(set))).toEqual([
      'set',
      { cookie_domain: 'none', allow_google_signals: false, allow_ad_personalization_signals: false },
    ]);
  });

  it('開始（js）には、今の時刻を渡す', () => {
    const before = Date.now();
    const [, js] = runBootstrap();
    const startedAt = Number(js[1]);
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(startedAt).toBeLessThanOrEqual(Date.now());
  });

  it('先に積まれているものがあれば、消さずに後ろへ足す', () => {
    expect(runBootstrap(['earlier']).map(([command]) => command)).toEqual(['earlier', 'set', 'js']);
  });
});
