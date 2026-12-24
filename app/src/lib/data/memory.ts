/**
 * Repository のインメモリ実装（開発・テスト・ローカル確認用）。index.ts からは DATA_STORE=memory のときだけ使う。
 *
 * vitest には依存しない（本番ツリーと同じ tsconfig.build.json の対象）。
 * 契約は types.ts のコメントのとおり: 並び順、null によるフィールド削除、NotFoundError、
 * deleteCascade の範囲（他エリアのデータは消さない）。
 * Firestore と同様、保存値は生レコードで持ち、読み出しのたびに normalize する。
 * 呼び出し側が返り値を書き換えても保存値に影響しないよう、出し入れは複製する。
 */
import type { KnowledgeIndexRecord } from '@/lib/search/types';
import {
  normalizeArea,
  normalizeKnowledgeDoc,
  normalizeSpot,
  type AnchorPoint,
  type Area,
  type KnowledgeDoc,
  type Spot,
} from '@/lib/types';
import {
  NotFoundError,
  type AnchorPointRepository,
  type AreaPatch,
  type AreaRepository,
  type ByAreaFilter,
  type ChatControlRepository,
  type KnowledgeDocPatch,
  type KnowledgeDocRepository,
  type KnowledgeIndexRepository,
  type LabelCatalogRepository,
  type RawAddedLabelsRecord,
  type RawChatControlRecord,
  type RawVisitorUsageRecord,
  type Repositories,
  type SpotPatch,
  type SpotRepository,
} from './types';
import { byCreatedAtAsc, byCreatedAtDesc } from './sort';

type Rec = Record<string, unknown>;

export interface MemorySeed {
  areas?: Area[];
  spots?: Spot[];
  anchorPoints?: AnchorPoint[];
  /** areaId が欠けた生レコードも投入できるよう、Partial を許す（読み出し時に GLOBAL_AREA_ID へ補完される）。 */
  knowledgeDocs?: Partial<KnowledgeDoc>[];
  /** 索引レコード（docId をキーに保存する）。 */
  knowledgeIndex?: KnowledgeIndexRecord[];
  /** チャットの切り替えの文書。形のおかしい文書の試験にも使えるよう、生の形で受け取る。省略時は文書なし。 */
  chatControl?: RawChatControlRecord;
  /** 来館者ごとの 1 日の質問の数の文書（来館者の番号をキーにした生の形）。省略時は文書なし。 */
  visitorUsage?: Record<string, RawVisitorUsageRecord>;
  /** 管理画面で足した定番のラベルの文書。形の崩れた文書の試験にも使えるよう、生の形で受け取る。省略時は文書なし。 */
  labelCatalog?: RawAddedLabelsRecord;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** undefined のキーを落として複製する（Firestore の保存と同じ扱い）。 */
function toStored(entity: object): Rec {
  const out: Rec = {};
  for (const [key, value] of Object.entries(entity)) {
    if (value !== undefined) out[key] = clone(value);
  }
  return out;
}

/** Patch を保存済みレコードに適用する。null = 削除、undefined = 据え置き。 */
function applyPatch(record: Rec, patch: object): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete record[key];
    else record[key] = clone(value);
  }
}

function matches(record: Rec, filter?: ByAreaFilter): boolean {
  return filter?.areaId === undefined || record.areaId === filter.areaId;
}

class Store {
  readonly records = new Map<string, Rec>();

  constructor(seed: ReadonlyArray<object> = []) {
    for (const entity of seed) this.put(entity);
  }

  put(entity: object): void {
    const id = (entity as { id?: unknown }).id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('memory repository: record has no id');
    }
    this.records.set(id, toStored(entity));
  }

  find(id: string): Rec | undefined {
    return this.records.get(id);
  }

  all(filter?: ByAreaFilter): Rec[] {
    return [...this.records.values()].filter((r) => matches(r, filter));
  }

  /** 存在しなければ NotFoundError。更新後のレコードを返す。 */
  patch(
    entity: ConstructorParameters<typeof NotFoundError>[0],
    id: string,
    patch: object,
  ): Rec {
    const record = this.records.get(id);
    if (!record) throw new NotFoundError(entity, id);
    applyPatch(record, patch);
    return record;
  }
}

/** 4 コレクションの生レコード（normalize 前）。id をキーにした複製。 */
export type MemoryDump = Record<
  'areas' | 'spots' | 'anchorPoints' | 'knowledgeDocs',
  Record<string, Record<string, unknown>>
>;

export type MemoryRepositories = Repositories & {
  /**
   * 保存されている生レコードの複製を返す（テスト用）。
   * null で削除したキーが本当に消えたかなど、normalize に吸収される差を確認するために使う。
   */
  dump(): MemoryDump;
  /** 来館者ごとの文書の生の形の複製（来館者の番号がキー。テスト用）。 */
  dumpVisitorUsage(): Record<string, Record<string, unknown>>;
};

export function createMemoryRepositories(seed: MemorySeed = {}): MemoryRepositories {
  const areaStore = new Store(seed.areas);
  const spotStore = new Store(seed.spots);
  const anchorStore = new Store(seed.anchorPoints);
  const knowledgeStore = new Store(seed.knowledgeDocs);

  const areas: AreaRepository = {
    async get(id) {
      const r = areaStore.find(id);
      return r ? normalizeArea(clone(r)) : null;
    },
    async list() {
      return areaStore.all().map((r) => normalizeArea(clone(r))).sort(byCreatedAtAsc);
    },
    async save(area) {
      areaStore.put(area);
    },
    async update(id, patch: AreaPatch) {
      return normalizeArea(clone(areaStore.patch('area', id, patch)));
    },
    async incrementSpotsRevision(id) {
      const r = areaStore.find(id);
      if (!r) throw new NotFoundError('area', id);
      r.spotsRevision = (typeof r.spotsRevision === 'number' ? r.spotsRevision : 0) + 1;
    },
    async deleteCascade(id) {
      // 件数制限（Firestore の 500 操作上限）は再現しない。契約コメントのみ。
      const spotIds = spotStore.all({ areaId: id }).map((r) => r.id as string);
      const anchorIds = anchorStore.all({ areaId: id }).map((r) => r.id as string);
      for (const sid of spotIds) spotStore.records.delete(sid);
      for (const aid of anchorIds) anchorStore.records.delete(aid);
      areaStore.records.delete(id);
      return { spots: spotIds.length, anchorPoints: anchorIds.length };
    },
  };

  const spots: SpotRepository = {
    async get(id) {
      const r = spotStore.find(id);
      return r ? normalizeSpot(clone(r)) : null;
    },
    async list(filter) {
      return spotStore.all(filter).map((r) => normalizeSpot(clone(r))).sort(byCreatedAtAsc);
    },
    async save(spot) {
      spotStore.put(spot);
    },
    async update(id, patch: SpotPatch) {
      return normalizeSpot(clone(spotStore.patch('spot', id, patch)));
    },
    async delete(id) {
      spotStore.records.delete(id);
    },
  };

  const anchorPoints: AnchorPointRepository = {
    async get(id) {
      const r = anchorStore.find(id);
      return r ? (clone(r) as unknown as AnchorPoint) : null;
    },
    async list(filter) {
      return anchorStore
        .all(filter)
        .map((r) => clone(r) as unknown as AnchorPoint)
        .sort(byCreatedAtAsc);
    },
    async save(anchor) {
      anchorStore.put(anchor);
    },
    async delete(id) {
      anchorStore.records.delete(id);
    },
  };

  const knowledgeDocs: KnowledgeDocRepository = {
    async get(id) {
      const r = knowledgeStore.find(id);
      return r ? normalizeKnowledgeDoc(clone(r)) : null;
    },
    async list(filter) {
      return knowledgeStore
        .all(filter)
        .map((r) => normalizeKnowledgeDoc(clone(r)))
        .sort(byCreatedAtDesc);
    },
    async save(doc) {
      knowledgeStore.put(doc);
    },
    async update(id, patch: KnowledgeDocPatch) {
      return normalizeKnowledgeDoc(clone(knowledgeStore.patch('knowledgeDoc', id, patch)));
    },
    async delete(id) {
      knowledgeStore.records.delete(id);
    },
  };

  // 索引レコードは docId がキー（他のコレクションの id とは別名なので Store は使わない）。
  const indexRecords = new Map<string, KnowledgeIndexRecord>();
  const indexRevisions = new Map<string, number>();
  const putIndex = (record: KnowledgeIndexRecord) => {
    // Firestore と同じく、undefined のフィールド（embedding なし）は保存しない。
    indexRecords.set(record.docId, toStored(record) as unknown as KnowledgeIndexRecord);
  };
  for (const record of seed.knowledgeIndex ?? []) putIndex(record);
  const readIndex = (predicate: (r: KnowledgeIndexRecord) => boolean): KnowledgeIndexRecord[] =>
    [...indexRecords.values()].filter(predicate).map((r) => clone(r));

  const knowledgeIndex: KnowledgeIndexRepository = {
    async listByAreas(areaIds) {
      const set = new Set(areaIds);
      return readIndex((r) => set.has(r.areaId));
    },
    async listAll() {
      return readIndex(() => true);
    },
    async findBySourceKeys(keys) {
      const set = new Set(keys);
      return readIndex((r) => set.has(r.sourceKey));
    },
    async get(docId) {
      const r = indexRecords.get(docId);
      return r ? clone(r) : null;
    },
    async save(record) {
      putIndex(record);
    },
    async delete(docId) {
      indexRecords.delete(docId);
    },
    async getRevisions(scopes) {
      return Object.fromEntries(scopes.map((scope) => [scope, indexRevisions.get(scope) ?? 0]));
    },
    async bumpRevision(scope) {
      indexRevisions.set(scope, (indexRevisions.get(scope) ?? 0) + 1);
    },
  };

  // チャットの切り替えの文書（1 つだけ）。無いときは null。
  let chatControlRecord: Rec | null = seed.chatControl ? toStored(seed.chatControl) : null;
  // 来館者ごとの文書。来館者の番号 → 生の文書。
  const visitorUsage = new Map<string, Rec>(
    Object.entries(seed.visitorUsage ?? {}).map(([id, record]) => [id, toStored(record)]),
  );

  const chatControl: ChatControlRepository = {
    async get() {
      return chatControlRecord ? clone(chatControlRecord) : null;
    },
    async transact(change, visitor) {
      // 読んでから書くまでの間に await を挟まない。1 つのスレッドの中で割り込まれないので、
      // 同時に呼ばれても 1 回ずつ順番に処理される（Firestore のトランザクションと同じ結果になる）。
      const current = chatControlRecord ? clone(chatControlRecord) : null;
      // 来館者の文書は要るときだけ読む。発行したばかりの番号なら読まずに「無い」とする（Firestore 実装と同じ）。
      const readsVisitor = visitor !== undefined && visitor.shouldRead(clone(current));
      let visitorCurrent: Rec | null | undefined;
      if (visitor && readsVisitor) {
        const existing = visitor.isNew ? undefined : visitorUsage.get(visitor.id);
        visitorCurrent = existing ? clone(existing) : null;
      }

      const { write, visitorWrite, result } = change(current, visitorCurrent);
      // 書く項目が無いときは文書を作らない（Firestore 実装と同じ）。undefined の項目は書かない。
      const stored = write ? toStored(write) : {};
      const visitorStored = visitorWrite ? toStored(visitorWrite) : {};
      const writesVisitor = Object.keys(visitorStored).length > 0;
      // 来館者の文書を change に渡していないのに書こうとしたら、何も書かずに止める（Firestore 実装と同じ）。
      if (writesVisitor && !(visitor && readsVisitor)) {
        throw new Error('来館者の文書を渡していない transact で visitorWrite が返されました。');
      }
      if (Object.keys(stored).length > 0) chatControlRecord = { ...(chatControlRecord ?? {}), ...stored };
      if (visitor && writesVisitor) {
        visitorUsage.set(visitor.id, { ...(visitorUsage.get(visitor.id) ?? {}), ...visitorStored });
      }
      return result;
    },
  };

  // 管理画面で足した定番のラベルの文書（1 つだけ）。無いときは null。
  let labelCatalogRecord: Rec | null = seed.labelCatalog ? toStored(seed.labelCatalog) : null;

  const labelCatalog: LabelCatalogRepository = {
    async get() {
      return labelCatalogRecord ? clone(labelCatalogRecord) : null;
    },
    async transact(change) {
      // 読んでから書くまでの間に await を挟まない（チャットの切り替えと同じく、同時に呼ばれても順番に処理される）。
      const { write, result } = change(labelCatalogRecord ? clone(labelCatalogRecord) : null);
      if (write) labelCatalogRecord = { ...(labelCatalogRecord ?? {}), ...toStored(write) };
      return result;
    },
  };

  const dumpOf = (store: Store): Record<string, Rec> =>
    Object.fromEntries([...store.records].map(([id, r]) => [id, clone(r)]));

  return {
    areas,
    spots,
    anchorPoints,
    knowledgeDocs,
    knowledgeIndex,
    chatControl,
    labelCatalog,
    dump: () => ({
      areas: dumpOf(areaStore),
      spots: dumpOf(spotStore),
      anchorPoints: dumpOf(anchorStore),
      knowledgeDocs: dumpOf(knowledgeStore),
    }),
    dumpVisitorUsage: () => Object.fromEntries([...visitorUsage].map(([id, r]) => [id, clone(r)])),
  };
}
