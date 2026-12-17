/**
 * ChatLogQuery の偽実装（テスト用）。外部には接続せず、環境変数も読まない。
 * 本番のコードからは import しない（lib/search/memory.ts と同じ扱い）。
 *
 * 契約:
 *   - 結果は生成時の data で固定する。recentChats / noHitChats / errorChats は先頭から limit 件（複製）を返す。
 *     noHitChats の truncated は data.noHitTruncated（既定は「limit を超える件数がある」）。
 *     since では絞り込まない（期間の検証は calls で受けた引数を見る）。countChats は data.count（既定 0 件）。
 *   - unsupported に挙げた操作は { supported: false } を返す（LOG_QUERY=none の再現）。
 *   - failNext(op) を呼ぶと、次の 1 回だけその操作を ChatLogQueryError で reject する。重ねて呼ぶと回数分たまる。
 *     failNext は unsupported より優先する。
 *   - 受けた引数は calls に呼ばれた順で記録する（失敗した呼び出しも含む）。
 */
import { ChatLogQueryError } from './types';
import type {
  ChatCount,
  ChatErrorLogEntry,
  ChatLogEntry,
  ChatLogQuery,
  ChatLogQueryOperation,
  NoHitChats,
} from './types';

export interface FakeChatLogQueryData {
  recentChats?: ChatLogEntry[];
  noHitChats?: ChatLogEntry[];
  /** noHitChats の truncated。省略すると、noHitChats の件数が limit を超えるときに true。 */
  noHitTruncated?: boolean;
  errorChats?: ChatErrorLogEntry[];
  count?: ChatCount;
  /** { supported: false } を返す操作。 */
  unsupported?: readonly ChatLogQueryOperation[];
}

export type FakeChatLogQueryCall =
  | { op: 'recentChats'; opts: { limit: number } }
  | { op: 'noHitChats'; opts: { limit: number; since: Date } }
  | { op: 'errorChats'; opts: { limit: number; since: Date } }
  | { op: 'countChats'; opts: { since: Date } };

export type FakeChatLogQuery = ChatLogQuery & {
  /** 次の 1 回だけ、その操作を ChatLogQueryError で失敗させる。cause を渡すとその値を cause に入れる。 */
  failNext(op: ChatLogQueryOperation, cause?: unknown): void;
  /** 受けた引数（呼ばれた順）。 */
  readonly calls: FakeChatLogQueryCall[];
};

export function createFakeChatLogQuery(data: FakeChatLogQueryData = {}): FakeChatLogQuery {
  const calls: FakeChatLogQueryCall[] = [];
  const failures = new Map<ChatLogQueryOperation, unknown[]>();
  const unsupported = new Set(data.unsupported ?? []);

  function takeFailure(op: ChatLogQueryOperation): void {
    const queue = failures.get(op);
    if (!queue || queue.length === 0) return;
    const cause = queue.shift();
    throw new ChatLogQueryError(op, undefined, { cause });
  }

  // 結果を返す前の共通処理（記録 → 失敗の注入 → 未設定）。未設定なら true。
  function enter(call: FakeChatLogQueryCall): boolean {
    calls.push(call);
    takeFailure(call.op);
    return unsupported.has(call.op);
  }

  function take<T>(entries: readonly T[] | undefined, limit: number): T[] {
    return (entries ?? []).slice(0, Math.max(0, limit));
  }

  return {
    async recentChats(opts) {
      if (enter({ op: 'recentChats', opts: { ...opts } })) return { supported: false };
      return { supported: true, value: take(data.recentChats, opts.limit) };
    },

    async noHitChats(opts) {
      if (enter({ op: 'noHitChats', opts: { ...opts } })) return { supported: false };
      const all = data.noHitChats ?? [];
      const value: NoHitChats = {
        entries: take(all, opts.limit),
        truncated: data.noHitTruncated ?? all.length > Math.max(0, opts.limit),
      };
      return { supported: true, value };
    },

    async errorChats(opts) {
      if (enter({ op: 'errorChats', opts: { ...opts } })) return { supported: false };
      return { supported: true, value: take(data.errorChats, opts.limit) };
    },

    async countChats(opts) {
      if (enter({ op: 'countChats', opts: { ...opts } })) return { supported: false };
      return { supported: true, value: { ...(data.count ?? { count: 0, truncated: false }) } };
    },

    failNext(op, cause = new Error(`fake chat log query: ${op} failed`)) {
      const queue = failures.get(op) ?? [];
      queue.push(cause);
      failures.set(op, queue);
    },

    calls,
  };
}
