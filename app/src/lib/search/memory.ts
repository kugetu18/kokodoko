/**
 * KnowledgeSearch のメモリ実装（開発・テスト用）。外部には接続せず、環境変数も読まない。
 * index.ts からは KNOWLEDGE_SEARCH=memory のときだけ使う（lib/data/memory.ts・lib/blob/memory.ts と同じ扱い）。
 *
 * 契約:
 *   - search: 取り込み済み（indexed）の文書だけが対象。areaId を指定したら、そのエリアと GLOBAL_AREA_ID のものだけ。
 *     スコアは seed の score があればその値。なければ質問の語（空白区切り、大文字小文字は区別しない）が本文に
 *     含まれる割合を 0.1 刻みに丸めた値で、1 語も含まれなければ返さない。本文は options.getBlobStore で読む
 *     （省略時は score を指定した文書だけが当たる）。スコアの降順（同点は登録順）で limit 件まで。
 *   - upsert: 同じ docId を置き換える。既定では取り込み中（indexed: false）で登録する（options.indexOnUpsert で変更可）。
 *     戻り値は indexOnUpsert が true なら { status: 'indexed' }、false なら { status: 'accepted' }。
 *   - removeBySource: source.key が一致する文書をすべて消し、件数を返す。
 *   - findIndexed: indexed の文書の key のうち、渡された key に含まれるもの。
 *
 * 失敗の扱い（hybrid と同じ）: 公開の各操作の中で起きた例外は、その操作名の KnowledgeSearchError にして投げる。
 *   通常の例外（BlobStore の失敗など）は message を NEUTRAL_MESSAGES の中立な文言にし、元の例外を cause に残す。
 *   既に KnowledgeSearchError のものは包み直さず、そのまま投げる。
 *   failNext で注入した失敗も、同じ包む処理を通る通常の例外として起こす。message だけは注入した文言を使う
 *   （画面や API の試験が、その文言がそのまま利用者に届くことを確かめるため）。
 */
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { getText } from '@/lib/blob';
import type { BlobStore } from '@/lib/blob/types';
import { NEUTRAL_MESSAGES } from './messages';
import { KnowledgeSearchError } from './types';
import type { KnowledgeHit, KnowledgeSearch } from './types';

export interface MemoryKnowledgeSeed {
  docId: string;
  areaId: string;
  sourceKey: string;
  /** 既定 true。 */
  indexed?: boolean;
  /** 指定するとこの値で固定する（足切りのテスト用）。 */
  score?: number;
}

export interface MemoryKnowledgeOptions {
  /** 本文照合用。省略時は score を指定した文書だけが当たる。 */
  getBlobStore?: () => BlobStore;
  /** 既定 false（upsert 直後は取り込み中。非同期の取り込みと同じ）。 */
  indexOnUpsert?: boolean;
}

type Operation = KnowledgeSearchError['operation'];

/**
 * failNext で注入する失敗。KnowledgeSearchError ではない通常の例外として投げ、包む処理で KnowledgeSearchError にする。
 * 包む処理は、この例外に限り注入した文言を message に引き継ぐ（それ以外の通常の例外は中立な文言にする）。
 */
class InjectedFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InjectedFailure';
  }
}

/**
 * 操作の中で起きた例外を、その操作名の KnowledgeSearchError にして投げる。
 * 既に KnowledgeSearchError のものはそのまま投げる（二重に包まない）。
 */
async function wrap<T>(operation: Operation, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof KnowledgeSearchError) throw e;
    const message = e instanceof InjectedFailure ? e.message : NEUTRAL_MESSAGES[operation];
    throw new KnowledgeSearchError(operation, message, { cause: e });
  }
}

export type MemoryKnowledgeSearch = KnowledgeSearch & {
  /** sourceKey が一致する文書を取り込み済みにする。該当が無ければ例外（テストの書き間違いを見つけるため）。 */
  markIndexed(sourceKey: string): void;
  /**
   * 次の 1 回だけ、その操作を KnowledgeSearchError で失敗させる。重ねて呼ぶと回数分たまる。
   * 操作の中で通常の例外として起こし、ほかの失敗と同じ包む処理を通す（message は渡した文言、cause はその例外）。
   */
  failNext(op: Operation, message?: string): void;
  /** 保持している文書の複製（登録順。indexed は必ず入る）。 */
  dump(): MemoryKnowledgeSeed[];
};

interface Entry {
  docId: string;
  areaId: string;
  sourceKey: string;
  indexed: boolean;
  score?: number;
}

function toSeed(e: Entry): MemoryKnowledgeSeed {
  return {
    docId: e.docId,
    areaId: e.areaId,
    sourceKey: e.sourceKey,
    indexed: e.indexed,
    ...(e.score !== undefined ? { score: e.score } : {}),
  };
}

export function createMemoryKnowledgeSearch(
  seed: MemoryKnowledgeSeed[] = [],
  options: MemoryKnowledgeOptions = {},
): MemoryKnowledgeSearch {
  const entries = new Map<string, Entry>();
  for (const s of seed) {
    entries.set(s.docId, {
      docId: s.docId,
      areaId: s.areaId,
      sourceKey: s.sourceKey,
      indexed: s.indexed ?? true,
      ...(s.score !== undefined ? { score: s.score } : {}),
    });
  }
  const failures = new Map<Operation, string[]>();

  function takeFailure(op: Operation): void {
    const queue = failures.get(op);
    const message = queue?.shift();
    if (message !== undefined) throw new InjectedFailure(message);
  }

  async function scoreOf(entry: Entry, terms: string[]): Promise<number | null> {
    if (entry.score !== undefined) return entry.score;
    if (!options.getBlobStore || terms.length === 0) return null;
    const body = await getText(options.getBlobStore(), entry.sourceKey);
    if (body === null) return null;
    const text = body.toLowerCase();
    const matched = terms.filter((t) => text.includes(t)).length;
    if (matched === 0) return null;
    return Math.round((matched / terms.length) * 10) / 10;
  }

  return {
    // 公開の各操作は本体を wrap に通す。失敗の注入（takeFailure）は本体の先頭で起こし、状態を変える前に失敗させる。
    search(query) {
      return wrap('search', async () => {
        takeFailure('search');
        const terms = query.text.toLowerCase().split(/\s+/).filter(Boolean);
        const scored: KnowledgeHit[] = [];
        for (const entry of entries.values()) {
          if (!entry.indexed) continue;
          if (query.areaId && entry.areaId !== query.areaId && entry.areaId !== GLOBAL_AREA_ID) continue;
          const score = await scoreOf(entry, terms);
          if (score === null) continue;
          scored.push({ docId: entry.docId, score });
        }
        // Array.prototype.sort は安定なので、同点は登録順のまま
        scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
        return scored.slice(0, Math.max(0, query.limit));
      });
    },

    upsert(entry) {
      return wrap('upsert', async () => {
        takeFailure('upsert');
        entries.set(entry.docId, {
          docId: entry.docId,
          areaId: entry.areaId,
          sourceKey: entry.source.key,
          indexed: options.indexOnUpsert ?? false,
        });
        return { status: options.indexOnUpsert ? 'indexed' : 'accepted' };
      });
    },

    removeBySource(source) {
      return wrap('remove', async () => {
        takeFailure('remove');
        let count = 0;
        for (const [docId, e] of entries) {
          if (e.sourceKey === source.key) {
            entries.delete(docId);
            count++;
          }
        }
        return count;
      });
    },

    findIndexed(sources) {
      return wrap('findIndexed', async () => {
        takeFailure('findIndexed');
        const wanted = new Set(sources.map((s) => s.key));
        const found = new Set<string>();
        for (const e of entries.values()) {
          if (e.indexed && wanted.has(e.sourceKey)) found.add(e.sourceKey);
        }
        return found;
      });
    },

    markIndexed(sourceKey) {
      let hit = false;
      for (const e of entries.values()) {
        if (e.sourceKey === sourceKey) {
          e.indexed = true;
          hit = true;
        }
      }
      if (!hit) throw new Error(`markIndexed: 該当する文書がありません: ${sourceKey}`);
    },

    failNext(op, message = `memory knowledge search: ${op} failed`) {
      const queue = failures.get(op) ?? [];
      queue.push(message);
      failures.set(op, queue);
    },

    dump() {
      return [...entries.values()].map(toSeed);
    },
  };
}
