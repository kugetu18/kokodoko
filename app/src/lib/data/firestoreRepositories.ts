/**
 * Repository の Firestore 実装。
 *
 * firebase-admin を import してよいのは、このファイルと `@/lib/admin/firebase` だけ。
 * モジュールのトップレベルでは Firestore に接続しない（`createFirestoreRepositories(db)` が
 * 呼ばれてから初めて db を使う）。
 *
 * コレクションのパスは `kokodoko/default/{areas,spots,anchorPoints,knowledgeDocs,knowledgeIndex,knowledgeIndexMeta}`。
 * チャットの切り替えは文書 1 つだけで、`kokodoko/default/chatControl/current`。
 * 来館者ごとの 1 日の質問の数は `kokodoko/default/visitorUsage/{来館者の番号}`（expireAt で TTL の自動削除を掛ける想定）。
 * 管理画面で足した定番のラベルも文書 1 つだけで、`kokodoko/default/labelCatalog/current`（全エリア共通）。
 * 他のデータと混ざらないよう、既存 DB 内のサブツリーに分離している（丸ごと削除できる）。
 * 永続データのパス・フィールド名はここでは変えない。
 */
import {
  FieldValue,
  getFirestore,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type Firestore,
} from 'firebase-admin/firestore';
import type { KnowledgeIndexRecord } from '@/lib/search/types';
import { getAdminApp } from '@/lib/admin/firebase';
import { logger } from '@/lib/logger';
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
  type RawVisitorUsageRecord,
  type Repositories,
  type SpotPatch,
  type SpotRepository,
} from './types';
import { byCreatedAtAsc, byCreatedAtDesc } from './sort';

const ROOT_COLLECTION = 'kokodoko';
const ROOT_DOC_ID = 'default';

/** チャットの切り替えの文書を置くコレクションと文書 ID（文書は 1 つだけ）。 */
const CHAT_CONTROL_COLLECTION = 'chatControl';
const CHAT_CONTROL_DOC_ID = 'current';

/** 管理画面で足した定番のラベルの文書を置くコレクションと文書 ID（文書は 1 つだけ）。 */
const LABEL_CATALOG_COLLECTION = 'labelCatalog';
const LABEL_CATALOG_DOC_ID = 'current';

/** 来館者ごとの 1 日の質問の数を置くコレクション（文書 ID は来館者の番号）。 */
const VISITOR_USAGE_COLLECTION = 'visitorUsage';

/** gRPC の NOT_FOUND。update() が存在しないドキュメントに対して返す。 */
const GRPC_NOT_FOUND = 5;

/**
 * Patch（null = 削除、undefined = 据え置き）を Firestore の update 用レコードに変換する。
 * null → FieldValue.delete()、undefined のキーは除去（Firestore は undefined を書けない）。
 */
export function toFirestoreUpdate(patch: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = value === null ? FieldValue.delete() : value;
  }
  return out;
}

/**
 * undefined のキーを除いた保存用レコード。除くのはトップレベルのキーだけで、ネストした値の中の undefined は
 * 対象外（Firestore は ignoreUndefinedProperties 未設定のため書き込みエラーになる）。
 */
function toFirestoreData(entity: object): DocumentData {
  const out: DocumentData = {};
  for (const [key, value] of Object.entries(entity)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Firestore の `in` 句の上限（要素数）。これを超える場合は分割して問い合わせる。 */
const FIRESTORE_IN_LIMIT = 30;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Firestore から読み出した索引レコードを KnowledgeIndexRecord に整える。
 * 知らないフィールドは捨てる。必須フィールド（docId・areaId・sourceKey・contentHash・updatedAt、text は文字列）が
 * 欠けるレコードは警告して null（呼び出し側で除外）。embedding が壊れている場合は embedding だけ無いものとして扱う。
 */
export function normalizeKnowledgeIndexRecord(data: unknown): KnowledgeIndexRecord | null {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  if (
    !isNonEmptyString(raw.docId) ||
    !isNonEmptyString(raw.areaId) ||
    !isNonEmptyString(raw.sourceKey) ||
    typeof raw.text !== 'string' ||
    !isNonEmptyString(raw.contentHash) ||
    typeof raw.updatedAt !== 'number'
  ) {
    void logger.warn({
      event: 'knowledge_index.invalid_record',
      docId: typeof raw.docId === 'string' ? raw.docId : null,
    });
    return null;
  }
  const record: KnowledgeIndexRecord = {
    docId: raw.docId,
    areaId: raw.areaId,
    sourceKey: raw.sourceKey,
    text: raw.text,
    contentHash: raw.contentHash,
    updatedAt: raw.updatedAt,
  };
  const emb = raw.embedding as Record<string, unknown> | undefined | null;
  if (emb !== undefined && emb !== null) {
    if (
      typeof emb.model === 'string' &&
      typeof emb.dims === 'number' &&
      Array.isArray(emb.vector) &&
      emb.vector.every((v) => typeof v === 'number')
    ) {
      record.embedding = { model: emb.model, dims: emb.dims, vector: emb.vector as number[] };
    } else {
      void logger.warn({ event: 'knowledge_index.invalid_embedding', docId: raw.docId });
    }
  }
  return record;
}

function isFirestoreNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === GRPC_NOT_FOUND
  );
}

// AnchorPoint には normalize 関数がないので、キャストはここ 1 箇所に集約する。
function toAnchorPoint(data: DocumentData): AnchorPoint {
  return data as AnchorPoint;
}

export function createFirestoreRepositories(db: Firestore): Repositories {
  const root = () => db.collection(ROOT_COLLECTION).doc(ROOT_DOC_ID);
  const areasCol = () => root().collection('areas');
  const spotsCol = () => root().collection('spots');
  const anchorsCol = () => root().collection('anchorPoints');
  const knowledgeCol = () => root().collection('knowledgeDocs');
  const indexCol = () => root().collection('knowledgeIndex');
  const indexMetaCol = () => root().collection('knowledgeIndexMeta');

  // 全件 or areaId 等価で取得する（orderBy は使わない。並び順はメモリ上で契約どおりに決める）。
  async function listRawDocs(
    col: CollectionReference<DocumentData>,
    filter?: ByAreaFilter,
  ): Promise<DocumentData[]> {
    const query = filter?.areaId !== undefined ? col.where('areaId', '==', filter.areaId) : col;
    const snap = await query.get();
    return snap.docs.map((d) => d.data());
  }

  // 部分更新して更新後の raw データを返す。存在しなければ NotFoundError。
  async function updateDoc(
    col: CollectionReference<DocumentData>,
    entity: 'area' | 'spot' | 'knowledgeDoc',
    id: string,
    update: Record<string, unknown>,
  ): Promise<DocumentData> {
    const ref = col.doc(id);
    if (Object.keys(update).length > 0) {
      try {
        await ref.update(update);
      } catch (err) {
        if (isFirestoreNotFound(err)) throw new NotFoundError(entity, id);
        throw err;
      }
    }
    const snap = await ref.get();
    const data = snap.data();
    if (!snap.exists || !data) throw new NotFoundError(entity, id);
    return data;
  }

  const areas: AreaRepository = {
    async get(id) {
      const snap = await areasCol().doc(id).get();
      return snap.exists ? normalizeArea(snap.data()) : null;
    },
    async list() {
      const docs = await listRawDocs(areasCol());
      return docs.map((d) => normalizeArea(d)).sort(byCreatedAtAsc);
    },
    async save(area: Area) {
      await areasCol().doc(area.id).set(toFirestoreData(area));
    },
    async update(id, patch: AreaPatch) {
      return normalizeArea(await updateDoc(areasCol(), 'area', id, toFirestoreUpdate(patch)));
    },
    async incrementSpotsRevision(id) {
      try {
        await areasCol().doc(id).update({ spotsRevision: FieldValue.increment(1) });
      } catch (err) {
        if (isFirestoreNotFound(err)) throw new NotFoundError('area', id);
        throw err;
      }
    },
    async deleteCascade(id) {
      const areaRef = areasCol().doc(id);
      const [spotsSnap, anchorsSnap] = await Promise.all([
        spotsCol().where('areaId', '==', id).get(),
        anchorsCol().where('areaId', '==', id).get(),
      ]);
      // 1 つの WriteBatch で全か無か。Firestore の 1 バッチ上限（500 操作）も現状と同じ。
      const batch = db.batch();
      for (const d of spotsSnap.docs) batch.delete(d.ref);
      for (const d of anchorsSnap.docs) batch.delete(d.ref);
      batch.delete(areaRef);
      await batch.commit();
      return { spots: spotsSnap.size, anchorPoints: anchorsSnap.size };
    },
  };

  const spots: SpotRepository = {
    async get(id) {
      const snap = await spotsCol().doc(id).get();
      return snap.exists ? normalizeSpot(snap.data()) : null;
    },
    async list(filter) {
      const docs = await listRawDocs(spotsCol(), filter);
      return docs.map((d) => normalizeSpot(d)).sort(byCreatedAtAsc);
    },
    async save(spot: Spot) {
      await spotsCol().doc(spot.id).set(toFirestoreData(spot));
    },
    async update(id, patch: SpotPatch) {
      return normalizeSpot(await updateDoc(spotsCol(), 'spot', id, toFirestoreUpdate(patch)));
    },
    async delete(id) {
      await spotsCol().doc(id).delete();
    },
  };

  const anchorPoints: AnchorPointRepository = {
    async get(id) {
      const snap = await anchorsCol().doc(id).get();
      const data = snap.data();
      return snap.exists && data ? toAnchorPoint(data) : null;
    },
    async list(filter) {
      const docs = await listRawDocs(anchorsCol(), filter);
      return docs.map(toAnchorPoint).sort(byCreatedAtAsc);
    },
    async save(anchor: AnchorPoint) {
      await anchorsCol().doc(anchor.id).set(toFirestoreData(anchor));
    },
    async delete(id) {
      await anchorsCol().doc(id).delete();
    },
  };

  const knowledgeDocs: KnowledgeDocRepository = {
    async get(id) {
      const snap = await knowledgeCol().doc(id).get();
      return snap.exists ? normalizeKnowledgeDoc(snap.data()) : null;
    },
    async list(filter) {
      const docs = await listRawDocs(knowledgeCol(), filter);
      return docs.map((d) => normalizeKnowledgeDoc(d)).sort(byCreatedAtDesc);
    },
    async save(doc: KnowledgeDoc) {
      await knowledgeCol().doc(doc.id).set(toFirestoreData(doc));
    },
    async update(id, patch: KnowledgeDocPatch) {
      return normalizeKnowledgeDoc(
        await updateDoc(knowledgeCol(), 'knowledgeDoc', id, toFirestoreUpdate(patch)),
      );
    },
    async delete(id) {
      await knowledgeCol().doc(id).delete();
    },
  };

  const toIndexRecords = (docs: ReadonlyArray<{ data(): DocumentData }>): KnowledgeIndexRecord[] =>
    docs
      .map((d) => normalizeKnowledgeIndexRecord(d.data()))
      .filter((r): r is KnowledgeIndexRecord => r !== null);

  const knowledgeIndex: KnowledgeIndexRepository = {
    async listByAreas(areaIds) {
      const unique = [...new Set(areaIds)];
      const snaps = await Promise.all(
        chunk(unique, FIRESTORE_IN_LIMIT).map((ids) => indexCol().where('areaId', 'in', ids).get()),
      );
      return snaps.flatMap((snap) => toIndexRecords(snap.docs));
    },
    async listAll() {
      const snap = await indexCol().get();
      return toIndexRecords(snap.docs);
    },
    async findBySourceKeys(keys) {
      const unique = [...new Set(keys)];
      const snaps = await Promise.all(
        chunk(unique, FIRESTORE_IN_LIMIT).map((ks) => indexCol().where('sourceKey', 'in', ks).get()),
      );
      return snaps.flatMap((snap) => toIndexRecords(snap.docs));
    },
    async get(docId) {
      const snap = await indexCol().doc(docId).get();
      return snap.exists ? normalizeKnowledgeIndexRecord(snap.data()) : null;
    },
    async save(record) {
      // set（merge なし）= 置き換え。embedding が undefined ならフィールドごと書かない。
      await indexCol().doc(record.docId).set(toFirestoreData(record));
    },
    async delete(docId) {
      await indexCol().doc(docId).delete();
    },
    async getRevisions(scopes) {
      const unique = [...new Set(scopes)];
      const out: Record<string, number> = {};
      for (const scope of unique) out[scope] = 0;
      if (unique.length === 0) return out;
      const snaps = await db.getAll(...unique.map((scope) => indexMetaCol().doc(scope)));
      snaps.forEach((snap, i) => {
        const revision = snap.exists ? (snap.data() as { revision?: unknown } | undefined)?.revision : 0;
        out[unique[i]] = typeof revision === 'number' ? revision : 0;
      });
      return out;
    },
    async bumpRevision(scope) {
      await indexMetaCol().doc(scope).set({ revision: FieldValue.increment(1) }, { merge: true });
    },
  };

  const chatControlDoc = () => root().collection(CHAT_CONTROL_COLLECTION).doc(CHAT_CONTROL_DOC_ID);
  const visitorUsageDoc = (id: string) => root().collection(VISITOR_USAGE_COLLECTION).doc(id);

  const chatControl: ChatControlRepository = {
    async get() {
      // 文書が無いとき data() は undefined を返すので、null にそろえる。
      const snap = await chatControlDoc().get();
      return snap.data() ?? null;
    },
    async transact(change, visitor) {
      // 読み書きのトランザクション。競合したときは SDK が関数ごと呼び直す（既定で最大 5 回）。
      // 結果は外の変数を経由せず、関数の戻り値として返す（やり直しの途中の値が残らないようにするため）。
      return db.runTransaction(async (tx) => {
        // チャットの切り替えの文書を先に読む（来館者の文書が要るかは、この中身で決まる）。
        const ref = chatControlDoc();
        const snap = await tx.get(ref);
        const current = snap.data() ?? null;

        // 来館者の文書は、要るときだけ読む。発行したばかりの番号なら文書は無いので読まない。
        // 読みはすべて書きより前に済ませる（Firestore のトランザクションの決まり）。
        let visitorRef: DocumentReference | null = null;
        let visitorCurrent: RawVisitorUsageRecord | null | undefined;
        if (visitor && visitor.shouldRead(current)) {
          visitorRef = visitorUsageDoc(visitor.id);
          visitorCurrent = visitor.isNew ? null : ((await tx.get(visitorRef)).data() ?? null);
        }

        const { write, visitorWrite, result } = change(current, visitorCurrent);
        // 書く項目が無いときは set を呼ばない。空の merge でも文書が作られてしまい、memory と食い違うため。
        const data = write ? toFirestoreData(write) : {};
        const visitorData = visitorWrite ? toFirestoreData(visitorWrite) : {};
        const writesVisitor = Object.keys(visitorData).length > 0;
        // 来館者の文書を change に渡していないのに書こうとしたら、決まりの誤りなので何も書かずに止める。
        if (writesVisitor && !visitorRef) {
          throw new Error('来館者の文書を渡していない transact で visitorWrite が返されました。');
        }
        if (Object.keys(data).length > 0) tx.set(ref, data, { merge: true });
        if (visitorRef && writesVisitor) tx.set(visitorRef, visitorData, { merge: true });
        return result;
      });
    },
  };

  const labelCatalogDoc = () => root().collection(LABEL_CATALOG_COLLECTION).doc(LABEL_CATALOG_DOC_ID);

  const labelCatalog: LabelCatalogRepository = {
    async get() {
      // 文書が無いとき data() は undefined を返すので、null にそろえる。
      const snap = await labelCatalogDoc().get();
      return snap.data() ?? null;
    },
    async transact(change) {
      // 競合したときは SDK が関数ごと呼び直す（既定で最大 5 回）。結果は関数の戻り値として返す。
      return db.runTransaction(async (tx) => {
        const ref = labelCatalogDoc();
        const snap = await tx.get(ref);
        const { write, result } = change(snap.data() ?? null);
        // merge でも配列は丸ごと置き換わるので、消した項目は残らない。残るのは items と updatedAt 以外の項目だけ。
        if (write) tx.set(ref, toFirestoreData(write), { merge: true });
        return result;
      });
    },
  };

  return { areas, spots, anchorPoints, knowledgeDocs, knowledgeIndex, chatControl, labelCatalog };
}

/** 本番用。初回呼び出し時に Firebase Admin を初期化して Firestore に接続する。 */
export function createDefaultFirestoreRepositories(options: { projectId?: string } = {}): Repositories {
  return createFirestoreRepositories(getFirestore(getAdminApp(options)));
}
