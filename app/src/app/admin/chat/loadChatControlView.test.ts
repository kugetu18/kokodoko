import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { loadChatControlView } from './loadChatControlView';

// 日本時間 2026-12-11 の昼。読む時点の「今」として使う。
const NOON = Date.parse('2026-12-11T03:00:00.000Z');

// ログの出力先を差し替えて中身を集める。
let logs: Array<Record<string, unknown>>;
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
});

// 差し込んだ保存先を元に戻す。
afterEach(() => {
  __setRepositoriesForTest(null);
});

// 画面が状態を読む処理。読めたときは状態、読めないときは null とエラーのログ。
describe('loadChatControlView', () => {
  it('読めたときは、渡した時刻での状態を返し、ログは出さない', async () => {
    __setRepositoriesForTest(createMemoryRepositories({ chatControl: { enabledUntil: NOON + 1 } }));
    expect(await loadChatControlView(NOON)).toMatchObject({ status: 'open', enabledUntil: NOON + 1 });
    // 期限ちょうどの時刻を渡すとオフになる（時刻は引数のものを使う）。
    expect(await loadChatControlView(NOON + 1)).toMatchObject({ status: 'closed', closedReason: 'expired' });
    expect(logs).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    ['Error', new Error('firestore down'), 'firestore down'],
    ['Error 以外', 'plain failure', 'plain failure'],
  ])('読めないとき（%s）は null を返し、error のログを出す', async (_label, thrown, message) => {
    // get が必ず失敗する保存先を差し込む。
    const repos = createMemoryRepositories();
    vi.spyOn(repos.chatControl, 'get').mockRejectedValue(thrown);
    __setRepositoriesForTest(repos);
    expect(await loadChatControlView(NOON)).toBeNull();
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.chat_control.read_failed', severity: 'ERROR', error: message }),
    ]);
  });
});
