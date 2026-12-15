import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_ENABLE_DURATION_MS, DEFAULT_CHAT_DAILY_LIMIT } from '@/lib/chatControl/policy';
import { __setRepositoriesForTest, type RawChatControlRecord } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { POST } from './route';

// 日本時間 2026-12-11 の昼。要求を受けた「今」として、時計をこの時刻に止める。
const NOON = Date.parse('2026-12-11T03:00:00.000Z');
// NOON の日本時間の日付。
const TODAY = '2026-12-11';

/** 本文の文字列をそのまま付けた POST の要求を作る（JSON でない本文の試験にも使う）。 */
function postRaw(rawBody: string): NextRequest {
  return new NextRequest('http://localhost/api/admin/chat-control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody,
  });
}

/** 値を JSON にして付けた POST の要求を作る。 */
const post = (body: unknown): NextRequest => postRaw(JSON.stringify(body));

/** 初期の文書を入れた memory の保存先を、入口に差し込む。 */
function setup(chatControl?: RawChatControlRecord) {
  const repos = createMemoryRepositories({ chatControl });
  __setRepositoriesForTest(repos);
  return repos;
}

// ログの出力先を差し替えて中身を集める。時計を止める。
let logs: Array<Record<string, unknown>>;
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
});

// 差し込んだ保存先と時計を元に戻す。
afterEach(() => {
  __setRepositoriesForTest(null);
  vi.useRealTimers();
});

// 正しい要求：オン・オフの切り替えと、保存される値。
describe('POST /api/admin/chat-control: 切り替え', () => {
  it('enable でオンにし、期限は今から 3 時間後。切り替え後の状態を返す', async () => {
    const repos = setup();
    const res = await POST(post({ action: 'enable' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      success: true,
      chatControl: {
        today: TODAY,
        status: 'open',
        closedReason: null,
        enabledUntil: NOON + CHAT_ENABLE_DURATION_MS,
        enabledAt: NOON,
        updatedAt: NOON,
        usageCount: 0,
        dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
      },
    });
    expect(await repos.chatControl.get()).toEqual({
      enabledUntil: NOON + CHAT_ENABLE_DURATION_MS,
      enabledAt: NOON,
      updatedAt: NOON,
    });
    // 切り替えはログに残す。
    expect(logs).toContainEqual(
      expect.objectContaining({ event: 'admin.chat_control.updated', action: 'enable', status: 'open' }),
    );
  });

  it('オン中にもう一度 enable すると、期限は今から置き直され、今日の受付数は残る', async () => {
    const repos = setup({ enabledUntil: NOON + 1000, enabledAt: NOON - 1000, usageDate: TODAY, usageCount: 5 });
    const res = await POST(post({ action: 'enable' }));
    expect(res.status).toBe(200);
    expect(await repos.chatControl.get()).toEqual({
      enabledUntil: NOON + CHAT_ENABLE_DURATION_MS,
      enabledAt: NOON,
      updatedAt: NOON,
      usageDate: TODAY,
      usageCount: 5,
    });
  });

  it('disable でオフにし、今日の受付数は残る', async () => {
    const repos = setup({ enabledUntil: NOON + 1000, usageDate: TODAY, usageCount: 5 });
    const res = await POST(post({ action: 'disable' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      chatControl: { status: 'closed', closedReason: 'disabled', enabledUntil: null, usageCount: 5 },
    });
    expect(await repos.chatControl.get()).toEqual({
      enabledUntil: 0,
      updatedAt: NOON,
      usageDate: TODAY,
      usageCount: 5,
    });
  });

  it('形のおかしい文書でも切り替えられ、壊れた値は読めないものとして返す', async () => {
    setup({ usageDate: TODAY, usageCount: 'x' });
    const res = await POST(post({ action: 'enable' }));
    expect(res.status).toBe(200);
    // 期限は正しく入ったが、受付数の形がおかしいのでオフ扱いのまま。
    expect(await res.json()).toMatchObject({
      chatControl: { status: 'closed', closedReason: 'invalid', usageCount: null },
    });
  });
});

// 不正な入力：何も書かずに 400。
describe('POST /api/admin/chat-control: 不正な入力', () => {
  // 本文はそのまま送る文字列で書く（JSON として読めないものも含めるため）。
  it.each<[string, string]>([
    ['JSON でない本文', '{action'],
    ['空の本文', ''],
    ['null', 'null'],
    ['配列', '["enable"]'],
    ['文字列', '"enable"'],
    ['action なし', '{}'],
    ['未知の action', '{"action":"reset"}'],
    ['継承した名前の action', '{"action":"toString"}'],
    ['大文字の action', '{"action":"ENABLE"}'],
    ['文字列でない action', '{"action":1}'],
    ['期限の長さを指定する操作', '{"action":"extend","durationMs":999}'],
  ])('%s は 400 で、何も書かない', async (_label, rawBody) => {
    const repos = setup();
    const res = await POST(postRaw(rawBody));
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: false, error: expect.stringContaining('enable') });
    expect(await repos.chatControl.get()).toBeNull();
  });

  it('action 以外の項目（期限の長さなど）は無視し、期限はサーバーの定数で決める', async () => {
    const repos = setup();
    await POST(post({ action: 'enable', durationMs: 999, enabledUntil: 1 }));
    expect(await repos.chatControl.get()).toMatchObject({ enabledUntil: NOON + CHAT_ENABLE_DURATION_MS });
  });
});

// 保存の失敗：500 で、内部の文言は返さずログにだけ出す。
describe('POST /api/admin/chat-control: 保存の失敗', () => {
  it.each<[string, unknown]>([
    ['Error', new Error('firestore down')],
    ['Error 以外', 'plain failure'],
  ])('transact が投げたら 500（%s）', async (_label, thrown) => {
    // transact が必ず失敗する保存先を差し込む。
    const repos = createMemoryRepositories();
    vi.spyOn(repos.chatControl, 'transact').mockRejectedValue(thrown);
    __setRepositoriesForTest(repos);
    const res = await POST(post({ action: 'disable' }));
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).not.toContain(String(thrown instanceof Error ? thrown.message : thrown));
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'admin.chat_control.update_failed',
        severity: 'ERROR',
        action: 'disable',
        error: thrown instanceof Error ? thrown.message : thrown,
      }),
    );
  });
});
