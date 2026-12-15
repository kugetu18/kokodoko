import { describe, expect, it, vi } from 'vitest';
import { createNoneChatLogQuery } from './none';

const SINCE = new Date('2026-10-07T00:00:00.000Z');

describe('createNoneChatLogQuery', () => {
  it('全メソッドが { supported: false } を返す（空配列や 0 件は返さない）', async () => {
    const query = createNoneChatLogQuery();
    expect(await query.recentChats({ limit: 10 })).toEqual({ supported: false });
    expect(await query.noHitChats({ limit: 10, since: SINCE })).toEqual({ supported: false });
    expect(await query.errorChats({ limit: 10, since: SINCE })).toEqual({ supported: false });
    expect(await query.countChats({ since: SINCE })).toEqual({ supported: false });
  });

  it('環境変数を読まず、外部にも接続しない', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    // process.env の読み出しを記録する
    const reads: PropertyKey[] = [];
    const env = new Proxy(
      { ...process.env },
      {
        get(target, key) {
          reads.push(key);
          return Reflect.get(target, key);
        },
      },
    );
    vi.spyOn(process, 'env', 'get').mockReturnValue(env);

    const query = createNoneChatLogQuery();
    await query.recentChats({ limit: 1 });
    await query.noHitChats({ limit: 1, since: SINCE });
    await query.errorChats({ limit: 1, since: SINCE });
    await query.countChats({ since: SINCE });
    expect(reads).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 記録が効いていることの確認（読めば残る）
    void process.env.NODE_ENV;
    expect(reads).toEqual(['NODE_ENV']);
  });
});
