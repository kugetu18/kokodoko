import { describe, expect, it } from 'vitest';
import { createFakeChatLogQuery } from './fake';
import { ChatLogQueryError } from './types';
import type { ChatLogEntry } from './types';

const SINCE = new Date('2026-10-07T00:00:00.000Z');

function entry(id: string): ChatLogEntry {
  return { insertId: id, timestamp: new Date(0), severity: 'INFO', event: 'chat.answer_generated' };
}

describe('createFakeChatLogQuery', () => {
  it('既定は全操作が 0 件（supported: true）', async () => {
    const q = createFakeChatLogQuery();
    expect(await q.recentChats({ limit: 10 })).toEqual({ supported: true, value: [] });
    expect(await q.noHitChats({ limit: 10, since: SINCE })).toEqual({
      supported: true,
      value: { entries: [], truncated: false },
    });
    expect(await q.errorChats({ limit: 10, since: SINCE })).toEqual({ supported: true, value: [] });
    expect(await q.countChats({ since: SINCE })).toEqual({ supported: true, value: { count: 0, truncated: false } });
  });

  it('固定した結果を先頭から limit 件返す（複製なので呼び出し側が変えても影響しない）', async () => {
    const q = createFakeChatLogQuery({ recentChats: [entry('a'), entry('b'), entry('c')], count: { count: 5, truncated: true } });
    const first = await q.recentChats({ limit: 2 });
    expect(first).toEqual({ supported: true, value: [entry('a'), entry('b')] });
    if (first.supported) first.value.pop();
    expect(await q.recentChats({ limit: 10 })).toEqual({ supported: true, value: [entry('a'), entry('b'), entry('c')] });
    expect(await q.countChats({ since: SINCE })).toEqual({ supported: true, value: { count: 5, truncated: true } });
  });

  it('noHitChats は { entries, truncated } を返し、truncated は limit を超える件数があるとき true（noHitTruncated で上書きできる）', async () => {
    const q = createFakeChatLogQuery({ noHitChats: [entry('a'), entry('b'), entry('c')] });
    expect(await q.noHitChats({ limit: 2, since: SINCE })).toEqual({
      supported: true,
      value: { entries: [entry('a'), entry('b')], truncated: true },
    });
    expect(await q.noHitChats({ limit: 3, since: SINCE })).toEqual({
      supported: true,
      value: { entries: [entry('a'), entry('b'), entry('c')], truncated: false },
    });

    const forced = createFakeChatLogQuery({ noHitChats: [entry('a')], noHitTruncated: true });
    expect(await forced.noHitChats({ limit: 10, since: SINCE })).toEqual({
      supported: true,
      value: { entries: [entry('a')], truncated: true },
    });
  });

  it('unsupported に挙げた操作だけ { supported: false }', async () => {
    const q = createFakeChatLogQuery({ unsupported: ['countChats'] });
    expect(await q.countChats({ since: SINCE })).toEqual({ supported: false });
    expect(await q.recentChats({ limit: 1 })).toEqual({ supported: true, value: [] });
  });

  it('failNext は次の 1 回だけ ChatLogQueryError で reject し、重ねると回数分たまる', async () => {
    const q = createFakeChatLogQuery({ unsupported: ['errorChats'] });
    const cause = new Error('detail');
    q.failNext('errorChats', cause);
    q.failNext('errorChats');
    const err = (await q.errorChats({ limit: 1, since: SINCE }).catch((e: unknown) => e)) as ChatLogQueryError;
    expect(err).toBeInstanceOf(ChatLogQueryError);
    expect(err.operation).toBe('errorChats');
    expect(err.cause).toBe(cause);
    await expect(q.errorChats({ limit: 1, since: SINCE })).rejects.toBeInstanceOf(ChatLogQueryError);
    expect(await q.errorChats({ limit: 1, since: SINCE })).toEqual({ supported: false });
    // 他の操作には影響しない
    expect(await q.noHitChats({ limit: 1, since: SINCE })).toEqual({
      supported: true,
      value: { entries: [], truncated: false },
    });
  });

  it('受けた引数を呼ばれた順に記録する（失敗した呼び出しも含む）', async () => {
    const q = createFakeChatLogQuery();
    q.failNext('recentChats');
    await q.recentChats({ limit: 3 }).catch(() => undefined);
    await q.countChats({ since: SINCE });
    expect(q.calls).toEqual([
      { op: 'recentChats', opts: { limit: 3 } },
      { op: 'countChats', opts: { since: SINCE } },
    ]);
  });
});
