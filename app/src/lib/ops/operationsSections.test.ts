import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeChatLogQuery } from './fake';
import { createNoneChatLogQuery } from './none';
import {
  CHAT_LOG_ERROR_MESSAGE,
  CHAT_LOG_UNAVAILABLE_MESSAGE,
  loadChatLogSections,
  NO_HIT_LIMIT,
  sectionDataOr,
  sectionMessages,
} from './operationsSections';
import type { ChatErrorLogEntry, ChatLogEntry, ChatLogQuery } from './types';

const NOW = new Date('2026-10-14T12:00:00.000Z');

function entry(id: string, cost?: number): ChatLogEntry {
  return {
    insertId: id,
    timestamp: new Date('2026-10-14T11:00:00.000Z'),
    severity: 'INFO',
    event: 'chat.answer_generated',
    ...(cost !== undefined ? { estimatedCostJpy: cost } : {}),
  };
}

const ERROR_ENTRY: ChatErrorLogEntry = { ...entry('e'), event: 'chat.failed', errorMessage: 'boom' };

let logs: Array<Record<string, unknown>>;

beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    logs.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
});

describe('loadChatLogSections: 4 通り', () => {
  it('ok: 各区画に結果が入り、サマリは recentChats と 24h 件数を組み合わせる', async () => {
    const query = createFakeChatLogQuery({
      recentChats: [entry('a', 0.2), entry('b')],
      noHitChats: [entry('n')],
      errorChats: [ERROR_ENTRY],
      count: { count: 42, truncated: false },
    });
    const sections = await loadChatLogSections(query, NOW);

    expect(sections).toEqual({
      recentChats: { state: 'ok', data: [entry('a', 0.2), entry('b')] },
      noHitChats: { state: 'ok', data: { entries: [entry('n')], truncated: false } },
      errorChats: { state: 'ok', data: [ERROR_ENTRY] },
      summary: {
        state: 'ok',
        data: {
          recentEntries: [entry('a', 0.2), entry('b')],
          requestCountLast24h: { count: 42, truncated: false },
        },
      },
    });
    expect(logs).toEqual([]);
  });

  it('0 件は ok のまま（未設定とは区別する）', async () => {
    const sections = await loadChatLogSections(createFakeChatLogQuery(), NOW);
    expect(sections.recentChats).toEqual({ state: 'ok', data: [] });
    expect(sections.summary).toEqual({
      state: 'ok',
      data: { recentEntries: [], requestCountLast24h: { count: 0, truncated: false } },
    });
  });

  it('unsupported: none の実装なら全区画が unsupported で、ログは出さない', async () => {
    const sections = await loadChatLogSections(createNoneChatLogQuery(), NOW);
    expect(sections).toEqual({
      recentChats: { state: 'unsupported' },
      noHitChats: { state: 'unsupported' },
      errorChats: { state: 'unsupported' },
      summary: { state: 'unsupported' },
    });
    expect(logs).toEqual([]);
  });

  it('error（reject）: 失敗した区画だけ error になり、他は表示できる。区画名付きでログを出す', async () => {
    const query = createFakeChatLogQuery({ noHitChats: [entry('n')] });
    query.failNext('errorChats');
    const sections = await loadChatLogSections(query, NOW);

    expect(sections.errorChats).toEqual({ state: 'error' });
    expect(sections.noHitChats).toEqual({ state: 'ok', data: { entries: [entry('n')], truncated: false } });
    expect(sections.recentChats.state).toBe('ok');
    expect(sections.summary.state).toBe('ok');
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        event: 'admin.operations.fetch_failed',
        source: 'errorChats',
        operation: 'errorChats',
        error: 'ログの照会に失敗しました',
      }),
    ]);
  });

  it('取得関数が同期で throw しても reject と同じく error にする', async () => {
    const fake = createFakeChatLogQuery();
    const query: ChatLogQuery = {
      ...fake,
      noHitChats: () => {
        throw new Error('sync boom');
      },
    };
    const sections = await loadChatLogSections(query, NOW);
    expect(sections.noHitChats).toEqual({ state: 'error' });
    expect(sections.recentChats.state).toBe('ok');
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.operations.fetch_failed', source: 'noHitChats', error: 'sync boom' }),
    ]);
    // ChatLogQueryError 以外の例外には operation を付けない
    expect(logs[0]).not.toHaveProperty('operation');
  });

  it('Error を渡すと照会せずに全区画を error にし、source: chatLogQuery でログを出す', async () => {
    const sections = await loadChatLogSections(new Error('LOG_GCP_PROJECT_ID が未設定です'), NOW);
    expect(sections).toEqual({
      recentChats: { state: 'error' },
      noHitChats: { state: 'error' },
      errorChats: { state: 'error' },
      summary: { state: 'error' },
    });
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'admin.operations.fetch_failed',
        source: 'chatLogQuery',
        error: 'LOG_GCP_PROJECT_ID が未設定です',
      }),
    ]);
  });
});

describe('loadChatLogSections: サマリの組み合わせ規則', () => {
  it('件数だけ error → サマリは error（recentChats は ok のまま）', async () => {
    const query = createFakeChatLogQuery({ recentChats: [entry('a', 1)] });
    query.failNext('countChats');
    const sections = await loadChatLogSections(query, NOW);
    expect(sections.summary).toEqual({ state: 'error' });
    expect(sections.recentChats).toEqual({ state: 'ok', data: [entry('a', 1)] });
    expect(logs).toEqual([expect.objectContaining({ source: 'requestCount24h' })]);
  });

  it('recentChats だけ error → サマリも error', async () => {
    const query = createFakeChatLogQuery();
    query.failNext('recentChats');
    const sections = await loadChatLogSections(query, NOW);
    expect(sections.recentChats).toEqual({ state: 'error' });
    expect(sections.summary).toEqual({ state: 'error' });
  });

  it('片方が unsupported → サマリは unsupported', async () => {
    const sections = await loadChatLogSections(createFakeChatLogQuery({ unsupported: ['countChats'] }), NOW);
    expect(sections.summary).toEqual({ state: 'unsupported' });
    expect(sections.recentChats.state).toBe('ok');

    const other = await loadChatLogSections(createFakeChatLogQuery({ unsupported: ['recentChats'] }), NOW);
    expect(other.summary).toEqual({ state: 'unsupported' });
  });

  it('error と unsupported が混ざれば error を優先する', async () => {
    const a = createFakeChatLogQuery({ unsupported: ['recentChats'] });
    a.failNext('countChats');
    expect((await loadChatLogSections(a, NOW)).summary).toEqual({ state: 'error' });

    const b = createFakeChatLogQuery({ unsupported: ['countChats'] });
    b.failNext('recentChats');
    expect((await loadChatLogSections(b, NOW)).summary).toEqual({ state: 'error' });
  });

  it('場所が出なかった質問の上限は 2,000 件で、truncated もそのまま渡す', async () => {
    expect(NO_HIT_LIMIT).toBe(2000);
    const sections = await loadChatLogSections(
      createFakeChatLogQuery({ noHitChats: [entry('a'), entry('b')], noHitTruncated: true }),
      NOW,
    );
    expect(sections.noHitChats).toEqual({ state: 'ok', data: { entries: [entry('a'), entry('b')], truncated: true } });
  });

  it('件数の truncated はそのまま渡す', async () => {
    const sections = await loadChatLogSections(
      createFakeChatLogQuery({ count: { count: 10000, truncated: true } }),
      NOW,
    );
    expect(sections.summary).toMatchObject({
      state: 'ok',
      data: { requestCountLast24h: { count: 10000, truncated: true } },
    });
  });
});

describe('loadChatLogSections: 渡す引数', () => {
  it('件数は 10（場所が出なかった質問だけ 2,000）、since は now から 7 日（該当なし・エラー）と 24 時間（件数）', async () => {
    const query = createFakeChatLogQuery();
    await loadChatLogSections(query, NOW);
    const sevenDaysAgo = new Date('2026-10-07T12:00:00.000Z');
    const oneDayAgo = new Date('2026-10-13T12:00:00.000Z');
    expect(query.calls).toHaveLength(4);
    expect(query.calls).toEqual(
      expect.arrayContaining([
        { op: 'recentChats', opts: { limit: 10 } },
        { op: 'noHitChats', opts: { limit: 2000, since: sevenDaysAgo } },
        { op: 'errorChats', opts: { limit: 10, since: sevenDaysAgo } },
        { op: 'countChats', opts: { since: oneDayAgo } },
      ]),
    );
  });
});

describe('sectionMessages / sectionDataOr', () => {
  it('ok は両方 null、unsupported は未設定の文言、error は障害の文言', () => {
    expect(sectionMessages({ state: 'ok', data: [] })).toEqual({ errorMessage: null, unavailableMessage: null });
    expect(sectionMessages({ state: 'unsupported' })).toEqual({
      errorMessage: null,
      unavailableMessage: 'この環境では、チャットの記録を読む設定になっていません。',
    });
    expect(sectionMessages({ state: 'error' })).toEqual({
      errorMessage: 'データの取得に失敗しました。',
      unavailableMessage: null,
    });
    expect(CHAT_LOG_ERROR_MESSAGE).toBe('データの取得に失敗しました。');
    expect(CHAT_LOG_UNAVAILABLE_MESSAGE).toBe('この環境では、チャットの記録を読む設定になっていません。');
  });

  it('ok ならその data、それ以外は fallback', () => {
    expect(sectionDataOr({ state: 'ok', data: [entry('a')] }, [])).toEqual([entry('a')]);
    expect(sectionDataOr<ChatLogEntry[]>({ state: 'unsupported' }, [])).toEqual([]);
    expect(sectionDataOr<number | null>({ state: 'error' }, null)).toBeNull();
  });
});
