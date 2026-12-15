/**
 * KnowledgeIndexStore のメモリ実装（テスト用。vitest には依存しない）。
 * 読み書きのたびに複製を返し・保存して、Firestore 版と同じく呼び出し側の変更が中に漏れないようにする。
 */
import type { KnowledgeIndexRecord, KnowledgeIndexStore } from '../types';

export type MemoryKnowledgeIndexStore = KnowledgeIndexStore & {
  /** 保持しているレコードの複製（保存順）。 */
  dump(): KnowledgeIndexRecord[];
  /** 改訂番号の複製。 */
  revisions(): Record<string, number>;
};

function clone(record: KnowledgeIndexRecord): KnowledgeIndexRecord {
  return {
    ...record,
    ...(record.embedding
      ? { embedding: { ...record.embedding, vector: [...record.embedding.vector] } }
      : {}),
  };
}

export function createMemoryKnowledgeIndexStore(
  seed: readonly KnowledgeIndexRecord[] = [],
): MemoryKnowledgeIndexStore {
  const records = new Map<string, KnowledgeIndexRecord>();
  for (const r of seed) records.set(r.docId, clone(r));
  const revs = new Map<string, number>();

  return {
    async listByAreas(areaIds) {
      const wanted = new Set(areaIds);
      return [...records.values()].filter((r) => wanted.has(r.areaId)).map(clone);
    },
    async listAll() {
      return [...records.values()].map(clone);
    },
    async findBySourceKeys(keys) {
      const wanted = new Set(keys);
      return [...records.values()].filter((r) => wanted.has(r.sourceKey)).map(clone);
    },
    async get(docId) {
      const r = records.get(docId);
      return r ? clone(r) : null;
    },
    async save(record) {
      records.set(record.docId, clone(record));
    },
    async delete(docId) {
      records.delete(docId);
    },
    async getRevisions(scopes) {
      const out: Record<string, number> = {};
      for (const s of scopes) out[s] = revs.get(s) ?? 0;
      return out;
    },
    async bumpRevision(scope) {
      revs.set(scope, (revs.get(scope) ?? 0) + 1);
    },
    dump() {
      return [...records.values()].map(clone);
    },
    revisions() {
      return Object.fromEntries(revs);
    },
  };
}
