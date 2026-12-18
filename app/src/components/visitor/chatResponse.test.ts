import { describe, expect, it } from 'vitest';
import { chatFailureText, isChatClosedNotice, readChatResponse, type ChatFailure } from './chatResponse';
import { VISITOR_TEXT } from './i18n/visitorText';

// JSON の本文を持つ応答を作る
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('readChatResponse（質問の応答を、成功か失敗の種類に分ける）', () => {
  // 成功の本文はそのまま返す
  it('success が true なら成功', async () => {
    const body = { success: true, text: '2 件あります', spotIds: ['s1'], citations: [{ title: '案内' }] };
    expect(await readChatResponse(jsonResponse(body))).toEqual({ ok: true, body });
  });

  // サーバーの実際の成功の形（route.ts）: spotIds と citations は空の配列もある。fallbackSpotId は付くことがある
  it.each([
    { success: true, text: '見つかりませんでした', citations: [], spotIds: [] },
    { success: true, text: '案内です', citations: [], spotIds: [], fallbackSpotId: 'spot-9' },
    // spotIds と citations が無い応答も受け付ける（画面の側で空として扱う）
    { success: true, text: '' },
  ])('正しい成功の形は通す: %j', async (body) => {
    expect(await readChatResponse(jsonResponse(body))).toEqual({ ok: true, body });
  });

  // 画面が使う中身の形が合わない成功の応答は、読めない応答として扱う
  it.each([
    { success: true },
    { success: true, text: 42 },
    { success: true, text: 'x', spotIds: 'spot-1' },
    { success: true, text: 'x', spotIds: ['spot-1', 2] },
    { success: true, text: 'x', spotIds: null },
    { success: true, text: 'x', citations: 'doc' },
    { success: true, text: 'x', citations: [null] },
    { success: true, text: 'x', citations: ['doc'] },
    { success: true, text: 'x', citations: [{ title: 3 }] },
    { success: true, text: 'x', citations: [{ name: 'doc' }] },
  ])('形の合わない成功の応答は invalidResponse: %j', async (body) => {
    expect(await readChatResponse(jsonResponse(body))).toEqual({ ok: false, failure: { kind: 'invalidResponse' } });
  });

  // fallbackSpotId の形は問わない（使う側で、空でない文字列のときだけ使う。以前と同じ扱い）
  it('fallbackSpotId の形は問わずに通す', async () => {
    const body = { success: true, text: 'x', spotIds: [], citations: [], fallbackSpotId: 5 };
    expect(await readChatResponse(jsonResponse(body))).toEqual({ ok: true, body });
  });

  // サーバーが失敗を返したときは、状態の番号とサーバーの文を残す
  it('success が true でなければ、状態の番号とサーバーの文', async () => {
    const res = jsonResponse({ success: false, error: 'ただいまチャットは休止中です。' }, 503);
    expect(await readChatResponse(res)).toEqual({
      ok: false,
      failure: { kind: 'http', status: 503, serverMessage: 'ただいまチャットは休止中です。' },
    });
  });

  // サーバーの文が無い・空・文字列でないときは null
  it.each([{ success: false }, { success: false, error: '  ' }, { success: false, error: 42 }, { text: 'x' }])(
    'サーバーの文が使えないときは null: %j',
    async (body) => {
      expect(await readChatResponse(jsonResponse(body, 500))).toEqual({
        ok: false,
        failure: { kind: 'http', status: 500, serverMessage: null },
      });
    },
  );

  // 200 でも success が true でなければ失敗（以前と同じ判定）
  it('200 でも success が false なら失敗', async () => {
    expect(await readChatResponse(jsonResponse({ success: false, error: 'x' }, 200))).toEqual({
      ok: false,
      failure: { kind: 'http', status: 200, serverMessage: 'x' },
    });
  });

  // JSON として読めない本文（ロードバランサーの HTML など）
  it('JSON として読めなければ invalidResponse', async () => {
    const res = new Response('<html>Bad Gateway</html>', { status: 502 });
    expect(await readChatResponse(res)).toEqual({ ok: false, failure: { kind: 'invalidResponse' } });
  });

  // JSON でも object でない本文
  it.each(['null', '"text"', '3'])('object でない JSON（%s）は invalidResponse', async (raw) => {
    const res = new Response(raw, { status: 200 });
    expect(await readChatResponse(res)).toEqual({ ok: false, failure: { kind: 'invalidResponse' } });
  });
});

describe('chatFailureText（失敗の種類から、今の言語の文を選ぶ）', () => {
  const closed: ChatFailure = { kind: 'http', status: 503, serverMessage: 'ただいまチャットは休止中です。' };

  // 同じ失敗でも、言語を切り替えると文が変わる
  it('サーバーの失敗: 日本語はサーバーの文、英語は状態の番号から選んだ文', () => {
    expect(chatFailureText(closed, VISITOR_TEXT.ja)).toBe('ただいまチャットは休止中です。');
    expect(chatFailureText(closed, VISITOR_TEXT.en)).toBe('Chat is currently unavailable.');
  });

  // 読めない応答と通信の失敗は、どちらの言語でも決まった文
  it.each(['ja', 'en'] as const)('%s: 読めない応答と通信の失敗', (locale) => {
    const text = VISITOR_TEXT[locale];
    expect(chatFailureText({ kind: 'invalidResponse' }, text)).toBe(text.invalidResponseError);
    expect(chatFailureText({ kind: 'network' }, text)).toBe(text.networkError);
  });
});

describe('isChatClosedNotice（休止中のお知らせか、赤いエラーかを分ける）', () => {
  // 応答を読み、失敗の種類を取り出す（成功なら試験を失敗させる）
  async function failureOf(res: Response): Promise<ChatFailure> {
    const result = await readChatResponse(res);
    if (result.ok) throw new Error('失敗の応答のはずが成功になった');
    return result.failure;
  }

  // サーバーが休止中に返す実際の応答（503 と文言）を読んだ結果
  it('休止中の応答（503）はお知らせ', async () => {
    const failure = await failureOf(jsonResponse({ success: false, error: 'ただいまチャットは休止中です。' }, 503));
    expect(isChatClosedNotice(failure)).toBe(true);
  });

  // サーバーの文が無い 503 でも、状態の番号で休止中と分かる
  it('文の無い 503 もお知らせ', () => {
    expect(isChatClosedNotice({ kind: 'http', status: 503, serverMessage: null })).toBe(true);
  });

  // 上限（429）・生成の失敗（500）・入力の誤り（400, 413）は、来館者に見せる失敗なので赤いエラーのまま
  it.each([400, 413, 429, 500, 502])('状態 %i の失敗はお知らせにしない', async (status) => {
    const failure = await failureOf(jsonResponse({ success: false, error: 'x' }, status));
    expect(isChatClosedNotice(failure)).toBe(false);
  });

  it('通信の失敗はお知らせにしない', () => {
    expect(isChatClosedNotice({ kind: 'network' })).toBe(false);
  });

  // 本文が JSON として読めない 503 は、手前の基盤の失敗かもしれないので赤いエラーのまま
  it('本文が読めない 503 はお知らせにしない', async () => {
    const failure = await failureOf(new Response('<html>Service Unavailable</html>', { status: 503 }));
    expect(failure).toEqual({ kind: 'invalidResponse' });
    expect(isChatClosedNotice(failure)).toBe(false);
  });
});
