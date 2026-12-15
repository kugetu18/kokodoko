import { describe, expect, it, vi } from 'vitest';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { ChatControlRepository } from '@/lib/data/types';
import { disableChat, enableChat, readChatControl, tryAdmitChat } from './operations';
import { CHAT_ENABLE_DURATION_MS, DEFAULT_CHAT_DAILY_LIMIT } from './policy';

// 日本時間 2026-12-11 の昼。操作の「今」として使う。
const NOON = Date.parse('2026-12-11T03:00:00.000Z');
// NOON の日本時間の日付。
const TODAY = '2026-12-11';
// 試験で使う来館者の番号。
const VISITOR_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VISITOR_ID = '22222222-2222-4222-8222-222222222222';

// 判定と管理画面が呼ぶ操作を、memory 実装の保存先と組み合わせて通しで確かめる。
describe('chatControl の操作（memory 実装で通しで確かめる）', () => {
  it('文書が無いときは受け付けず、状態は missing、文書も作らない', async () => {
    const repo = createMemoryRepositories().chatControl;
    expect(await tryAdmitChat(repo, NOON)).toEqual({ admitted: false, reason: 'missing' });
    expect(await readChatControl(repo, NOON)).toMatchObject({ status: 'closed', closedReason: 'missing' });
    expect(await repo.get()).toBeNull();
  });

  it('オンにしてから受け付け、オフにすると断る。今日の数はオフにしても残る', async () => {
    const repo = createMemoryRepositories().chatControl;
    // オンにする：期限は今から 3 時間後。
    expect(await enableChat(repo, NOON)).toMatchObject({
      status: 'open',
      enabledUntil: NOON + CHAT_ENABLE_DURATION_MS,
      usageCount: 0,
    });
    // 2 回受け付けると数は 2。
    await tryAdmitChat(repo, NOON + 1);
    expect(await tryAdmitChat(repo, NOON + 2)).toMatchObject({ admitted: true, usageCount: 2, usageDate: TODAY });
    // オフにすると断るが、今日の数は 2 のまま。
    expect(await disableChat(repo, NOON + 3)).toMatchObject({ status: 'closed', closedReason: 'disabled', usageCount: 2 });
    expect(await tryAdmitChat(repo, NOON + 4)).toEqual({ admitted: false, reason: 'disabled' });
    expect(await repo.get()).toEqual({
      enabledUntil: 0,
      enabledAt: NOON,
      updatedAt: NOON + 3,
      usageDate: TODAY,
      usageCount: 2,
    });
  });

  it('期限ちょうどの時刻からは受け付けない', async () => {
    const repo = createMemoryRepositories().chatControl;
    await enableChat(repo, NOON);
    const until = NOON + CHAT_ENABLE_DURATION_MS;
    expect(await tryAdmitChat(repo, until - 1)).toMatchObject({ admitted: true });
    expect(await tryAdmitChat(repo, until)).toEqual({ admitted: false, reason: 'expired' });
    expect(await readChatControl(repo, until)).toMatchObject({ status: 'closed', closedReason: 'expired', usageCount: 1 });
  });

  it('既定の上限ちょうどまで受け付け、その次は daily_limit で断る', async () => {
    // 上限の 1 つ手前まで使った文書から始める。
    const repo = createMemoryRepositories({
      chatControl: { enabledUntil: NOON + 1000, usageDate: TODAY, usageCount: DEFAULT_CHAT_DAILY_LIMIT - 1 },
    }).chatControl;
    expect(await tryAdmitChat(repo, NOON)).toMatchObject({ admitted: true, usageCount: DEFAULT_CHAT_DAILY_LIMIT });
    expect(await tryAdmitChat(repo, NOON)).toMatchObject({ admitted: false, reason: 'daily_limit' });
    expect(await readChatControl(repo, NOON)).toMatchObject({ status: 'daily_limit', usageCount: DEFAULT_CHAT_DAILY_LIMIT });
  });

  it('来館者の上限を渡すと、来館者ごとに 30 回目まで受け付け、31 回目は visitor_daily_limit で断る', async () => {
    const repos = createMemoryRepositories({ chatControl: { enabledUntil: NOON + 1000 } });
    const visitor = { id: VISITOR_ID, isNew: false, dailyLimit: 30 };
    // 30 回目までは受け付ける。
    for (let i = 1; i <= 30; i += 1) {
      expect(await tryAdmitChat(repos.chatControl, NOON, visitor)).toMatchObject({ admitted: true, visitorUsageCount: i });
    }
    // 31 回目は断り、全体の数も来館者の数も増えない。
    expect(await tryAdmitChat(repos.chatControl, NOON, visitor)).toMatchObject({
      admitted: false,
      reason: 'visitor_daily_limit',
      dailyLimit: 30,
    });
    expect(await repos.chatControl.get()).toMatchObject({ usageCount: 30 });
    expect(repos.dumpVisitorUsage()[VISITOR_ID]).toMatchObject({ usageDate: TODAY, usageCount: 30 });
    // 別の来館者は別に数える。
    expect(
      await tryAdmitChat(repos.chatControl, NOON, { ...visitor, id: OTHER_VISITOR_ID }),
    ).toMatchObject({ admitted: true, visitorUsageCount: 1 });
  });

  it('来館者の上限が 0 なら、来館者の文書を渡さず（読み書きせず）に受け付ける', async () => {
    const repos = createMemoryRepositories({ chatControl: { enabledUntil: NOON + 1000 } });
    // transact に渡る引数を見るため、本物を呼ぶまま記録する。
    const transact = vi.spyOn(repos.chatControl, 'transact');
    const result = await tryAdmitChat(repos.chatControl, NOON, { id: VISITOR_ID, isNew: false, dailyLimit: 0 });
    expect(result).toMatchObject({ admitted: true, visitorUsageCount: null });
    expect(transact.mock.calls[0]).toHaveLength(1);
    expect(repos.dumpVisitorUsage()).toEqual({});
  });

  it('来館者の指定は番号・発行したばかりか・読むかの判定として transact に渡す', async () => {
    const repos = createMemoryRepositories({ chatControl: { enabledUntil: NOON + 1000 } });
    // transact に渡る来館者の指定を見るため、本物を呼ぶまま記録する。
    const transact = vi.spyOn(repos.chatControl, 'transact');
    await tryAdmitChat(repos.chatControl, NOON, { id: VISITOR_ID, isNew: true, dailyLimit: 30 });
    const target = transact.mock.calls[0][1];
    expect(target).toMatchObject({ id: VISITOR_ID, isNew: true });
    // 読むかの判定は、全体がオフなら false。
    expect(target?.shouldRead({ enabledUntil: 0 })).toBe(false);
    expect(target?.shouldRead({ enabledUntil: NOON + 1000 })).toBe(true);
  });

  it('保存先の例外はそのまま投げる（閉じる側に倒すのは呼び出し側）', async () => {
    // get と transact が必ず失敗する保存先を用意する。
    const failing: ChatControlRepository = {
      get: vi.fn().mockRejectedValue(new Error('read failed')),
      transact: vi.fn().mockRejectedValue(new Error('tx failed')),
    };
    await expect(tryAdmitChat(failing, NOON)).rejects.toThrow('tx failed');
    await expect(enableChat(failing, NOON)).rejects.toThrow('tx failed');
    await expect(disableChat(failing, NOON)).rejects.toThrow('tx failed');
    await expect(readChatControl(failing, NOON)).rejects.toThrow('read failed');
  });
});
