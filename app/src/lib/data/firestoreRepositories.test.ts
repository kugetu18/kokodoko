import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { MAX_ADDED_LABELS } from '@/lib/adminLimits';
import { captureLogs } from '@/lib/auth/testing';
import { tryAdmitChat } from '@/lib/chatControl/operations';
import type { AddedLabel } from '@/lib/labelCatalog';
import {
  addCatalogLabel,
  BrokenLabelCatalogError,
  removeCatalogLabel,
  updateCatalogLabel,
} from '@/lib/labelCatalogOperations';
import type { KnowledgeIndexRecord } from '@/lib/search/types';
import {
  createFirestoreRepositories,
  normalizeKnowledgeIndexRecord,
  toFirestoreUpdate,
} from './firestoreRepositories';

describe('toFirestoreUpdate', () => {
  it('null を FieldValue.delete() に変換する', () => {
    const out = toFirestoreUpdate({ url: null });
    expect(Object.keys(out)).toEqual(['url']);
    expect((out.url as FieldValue).isEqual(FieldValue.delete())).toBe(true);
  });

  it('undefined のキーは除去する（据え置き）', () => {
    const out = toFirestoreUpdate({ name: undefined, description: 'x' });
    expect(out).toEqual({ description: 'x' });
    expect('name' in out).toBe(false);
  });

  it('値はそのまま通す（空文字・0・false・ネストした値も含む）', () => {
    const position = { x: 0.5, y: 0 };
    const out = toFirestoreUpdate({ description: '', mapAspectRatio: 0, flag: false, position });
    expect(out).toEqual({ description: '', mapAspectRatio: 0, flag: false, position });
  });

  it('null と undefined と値が混在しても、それぞれ正しく扱う', () => {
    const out = toFirestoreUpdate({ a: null, b: undefined, c: 1 });
    expect(Object.keys(out).sort()).toEqual(['a', 'c']);
    expect((out.a as FieldValue).isEqual(FieldValue.delete())).toBe(true);
    expect(out.c).toBe(1);
  });

  it('空の Patch は空レコードになる', () => {
    expect(toFirestoreUpdate({})).toEqual({});
  });
});

// ---- knowledgeIndex ----
// 最小の偽 Firestore。このテストが使う API（collection/doc/get/set/delete/where(in)/getAll）だけを持ち、
// where('in') の要素数が 30 を超えたら本物と同様に失敗する。set の undefined は本物と同様に拒否する。

type Data = Record<string, unknown>;

function isIncrement(value: unknown): boolean {
  return (
    value instanceof FieldValue && value.isEqual(FieldValue.increment(1))
  );
}

function createFakeDb() {
  const store = new Map<string, Data>(); // path -> data
  const queries: Array<{ path: string; field: string; values: unknown[] }> = [];
  let getAllCalls = 0;

  const snapOf = (path: string, id: string) => {
    const data = store.get(path);
    return { id, exists: data !== undefined, data: () => (data ? structuredClone(data) : undefined) };
  };
  const docRef = (colPath: string, id: string) => {
    const path = `${colPath}/${id}`;
    return {
      path,
      get: async () => snapOf(path, id),
      set: async (data: Data, options?: { merge?: boolean }) => {
        const next: Data = options?.merge ? { ...(store.get(path) ?? {}) } : {};
        for (const [k, v] of Object.entries(data)) {
          if (v === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (field "${k}")`);
          if (isIncrement(v)) next[k] = (typeof next[k] === 'number' ? (next[k] as number) : 0) + 1;
          else next[k] = structuredClone(v);
        }
        store.set(path, next);
      },
      delete: async () => {
        store.delete(path);
      },
    };
  };
  const colRef = (colPath: string) => ({
    doc: (id: string) => docRef(colPath, id),
    get: async () => ({
      docs: [...store.keys()]
        .filter((p) => p.startsWith(`${colPath}/`) && !p.slice(colPath.length + 1).includes('/'))
        .map((p) => snapOf(p, p.slice(colPath.length + 1))),
    }),
    where: (field: string, op: string, values: unknown[]) => {
      if (op !== 'in') throw new Error(`unsupported op ${op}`);
      if (values.length > 30) throw new Error('INVALID_ARGUMENT: too many values in "in" filter');
      queries.push({ path: colPath, field, values });
      return {
        get: async () => ({
          docs: [...store.keys()]
            .filter((p) => p.startsWith(`${colPath}/`) && values.includes(store.get(p)?.[field]))
            .map((p) => snapOf(p, p.slice(colPath.length + 1))),
        }),
      };
    },
  });
  // トランザクションの偽物の状態。abortsToInject 回だけ確定をわざと失敗させ、やり直しを起こす。
  // onAbort は失敗させた直後（やり直しの前）に呼ぶ。その間に別の要求が書いた、という状況を作るために使う。
  // 読み取り・確定した書き込み・試行の回数を数え、質問 1 回あたりの操作数を確かめる。
  const tx: { abortsToInject: number; attempts: number; gets: number; sets: number; onAbort?: () => void } = {
    abortsToInject: 0,
    attempts: 0,
    gets: 0,
    sets: 0,
  };
  // SDK の既定の試行回数（最初の 1 回を含む）。本物の SDK と同じ 5 回にする。
  const MAX_ATTEMPTS = 5;
  type FakeDocRef = ReturnType<typeof docRef>;

  /**
   * 読み書きのトランザクションの偽物。tx.get と tx.set（merge あり）だけに対応する。
   * 本物と違いうる点：やり直しは abortsToInject で起こしたときだけ（本物は競合で起きる）。待ち時間を置かずにすぐやり直す。
   * 試行を使い切ったときのエラーの形（code 10 = ABORTED）は推測。
   */
  async function runTransaction<T>(fn: (t: unknown) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      tx.attempts += 1;
      // 書き込みは確定までためておく。
      const pending: Array<{ ref: FakeDocRef; data: Data; options?: { merge?: boolean } }> = [];
      const t = {
        async get(ref: FakeDocRef) {
          // 本物と同じく、書いた後の読み取りは失敗させる。
          if (pending.length > 0) {
            throw new Error('Firestore transactions require all reads to be executed before all writes.');
          }
          tx.gets += 1;
          return ref.get();
        },
        set(ref: FakeDocRef, data: Data, options?: { merge?: boolean }) {
          pending.push({ ref, data, options });
          return t;
        },
      };
      const result = await fn(t);
      // わざと失敗させる回数が残っていれば、書き込みを捨ててやり直す。
      if (tx.abortsToInject > 0) {
        tx.abortsToInject -= 1;
        tx.onAbort?.();
        continue;
      }
      // 確定：ためた書き込みを反映する。
      for (const w of pending) {
        await w.ref.set(w.data, w.options);
        tx.sets += 1;
      }
      return result;
    }
    throw Object.assign(new Error('10 ABORTED: Transaction was aborted (fake)'), { code: 10 });
  }

  const db = {
    runTransaction,
    collection: (name: string) => ({
      doc: (id: string) => ({
        collection: (sub: string) => colRef(`${name}/${id}/${sub}`),
      }),
    }),
    getAll: async (...refs: Array<{ path: string }>) => {
      getAllCalls += 1;
      return refs.map((r) => snapOf(r.path, r.path.slice(r.path.lastIndexOf('/') + 1)));
    },
  } as unknown as Firestore;
  return { db, store, queries, getAllCalls: () => getAllCalls, tx };
}

const ROOT = 'kokodoko/default';

const indexRecord = (
  docId: string,
  areaId: string,
  extra: Partial<KnowledgeIndexRecord> = {},
): KnowledgeIndexRecord => ({
  docId,
  areaId,
  sourceKey: `knowledge/${areaId}/${docId}.txt`,
  text: `本文 ${docId}`,
  contentHash: `hash-${docId}`,
  updatedAt: 10,
  ...extra,
});

describe('knowledgeIndex (Firestore)', () => {
  it('保存と読み取りの往復。パスは kokodoko/default/knowledgeIndex/{docId}', async () => {
    const { db, store } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    const rec = indexRecord('d1', 'a1', { embedding: { model: 'm', dims: 2, vector: [0.5, -1] } });
    await repo.save(rec);
    expect(store.has(`${ROOT}/knowledgeIndex/d1`)).toBe(true);
    expect(await repo.get('d1')).toEqual(rec);
    expect(await repo.listAll()).toEqual([rec]);
    expect(await repo.get('none')).toBeNull();
  });

  it('embedding なしのレコード: undefined を書かずに保存でき、読むと embedding のキーが無い', async () => {
    const { db, store } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.save(indexRecord('d1', 'a1', { embedding: undefined }));
    expect('embedding' in (store.get(`${ROOT}/knowledgeIndex/d1`) ?? {})).toBe(false);
    const got = await repo.get('d1');
    expect(got).toEqual(indexRecord('d1', 'a1'));
    expect('embedding' in (got ?? {})).toBe(false);
  });

  it('save は置き換え（merge なし）。古い embedding は残らない', async () => {
    const { db } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.save(indexRecord('d1', 'a1', { embedding: { model: 'm', dims: 1, vector: [1] } }));
    await repo.save(indexRecord('d1', 'a1', { text: '新' }));
    const got = await repo.get('d1');
    expect(got?.text).toBe('新');
    expect(got?.embedding).toBeUndefined();
  });

  it('listByAreas は in 句で絞り込み、空配列なら問い合わせずに []', async () => {
    const { db, queries } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.save(indexRecord('d1', 'a1'));
    await repo.save(indexRecord('d2', 'a2'));
    await repo.save(indexRecord('d3', '_global'));
    expect((await repo.listByAreas(['a1', '_global'])).map((r) => r.docId).sort()).toEqual(['d1', 'd3']);
    expect(queries).toEqual([
      { path: `${ROOT}/knowledgeIndex`, field: 'areaId', values: ['a1', '_global'] },
    ]);
    queries.length = 0;
    expect(await repo.listByAreas([])).toEqual([]);
    expect(queries).toEqual([]);
  });

  it('findBySourceKeys は 30 件ずつに分けて問い合わせ、結果を結合する', async () => {
    const { db, queries } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    const recs = Array.from({ length: 65 }, (_, i) => indexRecord(`d${i}`, 'a1'));
    for (const r of recs) await repo.save(r);
    const keys = recs.map((r) => r.sourceKey);
    const got = await repo.findBySourceKeys([...keys, 'knowledge/a1/none.txt']);
    expect(got).toHaveLength(65);
    expect(queries.map((q) => q.values.length)).toEqual([30, 30, 6]);
    expect(queries.every((q) => q.field === 'sourceKey')).toBe(true);
    queries.length = 0;
    expect(await repo.findBySourceKeys([])).toEqual([]);
    expect(queries).toEqual([]);
  });

  it('listByAreas も 30 件を超えるエリアは分割する', async () => {
    const { db, queries } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.save(indexRecord('d1', 'area-44'));
    const got = await repo.listByAreas(Array.from({ length: 45 }, (_, i) => `area-${i}`));
    expect(got.map((r) => r.docId)).toEqual(['d1']);
    expect(queries.map((q) => q.values.length)).toEqual([30, 15]);
  });

  it('delete は対象だけ消す。無い id でも成功', async () => {
    const { db } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.save(indexRecord('d1', 'a1'));
    await repo.save(indexRecord('d2', 'a1'));
    await repo.delete('d1');
    await repo.delete('missing');
    expect((await repo.listAll()).map((r) => r.docId)).toEqual(['d2']);
  });

  it('getRevisions は getAll 1 回で読み、未登録は 0', async () => {
    const { db, store, getAllCalls } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    store.set(`${ROOT}/knowledgeIndexMeta/a1`, { revision: 7 });
    expect(await repo.getRevisions(['a1', '_global', 'a2'])).toEqual({ a1: 7, _global: 0, a2: 0 });
    expect(getAllCalls()).toBe(1);
    expect(await repo.getRevisions([])).toEqual({});
    expect(getAllCalls()).toBe(1);
  });

  it('bumpRevision は increment(merge)。未登録は 1、以降 +1。他スコープは動かない', async () => {
    const { db, store } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    await repo.bumpRevision('a1');
    expect(store.get(`${ROOT}/knowledgeIndexMeta/a1`)).toEqual({ revision: 1 });
    await repo.bumpRevision('a1');
    expect(await repo.getRevisions(['a1', '_global'])).toEqual({ a1: 2, _global: 0 });
  });

  it('必須フィールドが欠けたレコードは警告して除外し、知らないフィールドは捨てる', async () => {
    const logs = captureLogs();
    const { db, store } = createFakeDb();
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    store.set(`${ROOT}/knowledgeIndex/bad`, { docId: 'bad', areaId: 'a1' });
    store.set(`${ROOT}/knowledgeIndex/ok`, { ...indexRecord('ok', 'a1'), legacyField: 'x' });
    expect(await repo.listAll()).toEqual([indexRecord('ok', 'a1')]);
    expect(await repo.get('bad')).toBeNull();
    const excluded = expect.objectContaining({
      severity: 'WARNING',
      event: 'knowledge_index.invalid_record',
      docId: 'bad',
    });
    expect(logs).toEqual([excluded, excluded]);
  });
});

describe('normalizeKnowledgeIndexRecord', () => {
  it('壊れた embedding は無いものとして扱い、レコード自体は残す', () => {
    const logs = captureLogs();
    const got = normalizeKnowledgeIndexRecord({
      ...indexRecord('d1', 'a1'),
      embedding: { model: 'm', dims: 2, vector: 'nope' },
    });
    expect(got).toEqual(indexRecord('d1', 'a1'));
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'knowledge_index.invalid_embedding', docId: 'd1' }),
    ]);
  });
});

// ---- 失敗と境界 ----

/** 文書の update が、指定の例外で失敗するだけの偽 Firestore。 */
function createFailingUpdateDb(failure: Error): Firestore {
  const doc = { update: async () => Promise.reject(failure) };
  const inner = { doc: () => doc };
  return { collection: () => ({ doc: () => ({ collection: () => inner }) }) } as unknown as Firestore;
}

describe('NotFound 以外の失敗 (Firestore)', () => {
  // 権限や通信の失敗を「対象が無い」に取り違えないよう、もとの例外のまま投げる
  const failure = Object.assign(new Error('7 PERMISSION_DENIED'), { code: 7 });

  it('update は、もとの例外をそのまま投げる', async () => {
    const { areas } = createFirestoreRepositories(createFailingUpdateDb(failure));
    await expect(areas.update('a1', { name: 'x' })).rejects.toBe(failure);
  });

  it('incrementSpotsRevision は、もとの例外をそのまま投げる', async () => {
    const { areas } = createFirestoreRepositories(createFailingUpdateDb(failure));
    await expect(areas.incrementSpotsRevision('a1')).rejects.toBe(failure);
  });
});

describe('索引の壊れた値 (Firestore)', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['文字列', 'record'],
    ['数値', 5],
    ['docId が文字列でないレコード', { ...indexRecord('d1', 'a1'), docId: 5 }],
  ])('%s は null にし、ログの docId は null', (_label, data) => {
    const logs = captureLogs();
    expect(normalizeKnowledgeIndexRecord(data)).toBeNull();
    expect(logs).toEqual([expect.objectContaining({ event: 'knowledge_index.invalid_record', docId: null })]);
  });

  it('版の文書の revision が数値でない・無いときは 0', async () => {
    const { db, store } = createFakeDb();
    store.set(`${ROOT}/knowledgeIndexMeta/a1`, { revision: '3' });
    store.set(`${ROOT}/knowledgeIndexMeta/a2`, {});
    const repo = createFirestoreRepositories(db).knowledgeIndex;
    expect(await repo.getRevisions(['a1', 'a2'])).toEqual({ a1: 0, a2: 0 });
  });
});

// ---- chatControl ----

// チャットの切り替えの文書の Firestore 実装。置き場所・merge・読み書きの回数・トランザクションのやり直し。
describe('chatControl (Firestore)', () => {
  // 文書の置き場所（1 つだけ）。
  const PATH = `${ROOT}/chatControl/current`;
  // 日本時間 2026-12-11 の昼。受け付けの「今」として使う。
  const NOON = Date.parse('2026-12-11T03:00:00.000Z');
  // NOON の時点でオン（期限は 1 時間後）の文書。
  const onDoc = { enabledUntil: NOON + 60 * 60 * 1000 };

  it('get は文書が無ければ null、あれば生の値を返す。置き場所は kokodoko/default/chatControl/current', async () => {
    const { db, store } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    expect(await repo.get()).toBeNull();
    store.set(PATH, { enabledUntil: 'x' });
    expect(await repo.get()).toEqual({ enabledUntil: 'x' });
  });

  it('transact は merge で書き、書いていない項目は残る。write が無ければ set を呼ばない', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { usageDate: '2026-12-11', usageCount: 3 });
    // 書く項目が無いとき：読み取りだけで、書き込みは 0。
    await repo.transact(() => ({ result: null }));
    expect(tx).toMatchObject({ gets: 1, sets: 0 });
    // 書く項目があるとき：その項目だけを重ねる。
    await repo.transact(() => ({ write: { enabledUntil: 0 }, result: null }));
    expect(store.get(PATH)).toEqual({ usageDate: '2026-12-11', usageCount: 3, enabledUntil: 0 });
    expect(tx).toMatchObject({ gets: 2, sets: 1 });
  });

  it('受け付けは読み取り 1・書き込み 1、断るときは読み取り 1・書き込み 0', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    // オン中：受け付けて数を書く。
    store.set(PATH, { ...onDoc });
    expect(await tryAdmitChat(repo, NOON)).toMatchObject({ admitted: true, usageCount: 1 });
    expect(tx).toMatchObject({ gets: 1, sets: 1 });
    // オフ：読むだけで書かない。
    store.set(PATH, { enabledUntil: 0 });
    expect(await tryAdmitChat(repo, NOON)).toEqual({ admitted: false, reason: 'disabled' });
    expect(tx).toMatchObject({ gets: 2, sets: 1 });
  });

  it('やり直しが 1 回起きると change は 2 回呼ばれるが、書き込みは最後の 1 回分だけ', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { ...onDoc, usageDate: '2026-12-11', usageCount: 4 });
    // 最初の確定をわざと失敗させる。
    tx.abortsToInject = 1;
    // change の偽物。読んだ数に 1 を足して書き、読んだ数を結果として返す。呼ばれた回数を数えるため vi.fn にする。
    const change = vi.fn((current: Record<string, unknown> | null) => ({
      write: { usageCount: (current?.usageCount as number) + 1 },
      result: current?.usageCount,
    }));
    expect(await repo.transact(change)).toBe(4);
    expect(change).toHaveBeenCalledTimes(2);
    // 2 回目も同じ値（4）を読み、確定は 1 回だけなので数は 5。
    expect(store.get(PATH)).toMatchObject({ usageCount: 5 });
    expect(tx).toMatchObject({ attempts: 2, gets: 2, sets: 1 });
  });

  // ---- 来館者の文書も一緒に読み書きする受け付け ----

  // 試験で使う来館者の番号と、その文書の置き場所。
  const VISITOR = '11111111-1111-4111-8111-111111111111';
  const VISITOR_PATH = `${ROOT}/visitorUsage/${VISITOR}`;
  // 来館者の上限 30 の指定（Cookie を持って送った番号）。
  const returning = { id: VISITOR, isNew: false, dailyLimit: 30 };

  it('発行したばかりの番号では来館者の文書を読まない（読み取り 1・書き込み 2）。文書は kokodoko/default/visitorUsage/{番号}', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { ...onDoc });
    expect(await tryAdmitChat(repo, NOON, { ...returning, isNew: true })).toMatchObject({
      admitted: true,
      visitorUsageCount: 1,
    });
    expect(tx).toMatchObject({ gets: 1, sets: 2 });
    // 来館者の文書には日付・数・自動削除の時刻（日時の型。次の日本時間 0 時）を書く。
    expect(store.get(VISITOR_PATH)).toEqual({
      usageDate: '2026-12-11',
      usageCount: 1,
      expireAt: new Date('2026-12-11T15:00:00.000Z'),
    });
  });

  it('Cookie を持って送った番号では来館者の文書も読む（読み取り 2・書き込み 2）。前の日の文書は 0 から数える', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { ...onDoc });
    // 前の日に上限まで使った文書が、自動削除されずに残っている。
    store.set(VISITOR_PATH, { usageDate: '2026-12-10', usageCount: 30 });
    expect(await tryAdmitChat(repo, NOON, returning)).toMatchObject({ admitted: true, visitorUsageCount: 1 });
    expect(tx).toMatchObject({ gets: 2, sets: 2 });
    expect(store.get(VISITOR_PATH)).toMatchObject({ usageDate: '2026-12-11', usageCount: 1 });
  });

  it('全体がオフなら来館者の文書を読まず、読み取り 1・書き込み 0 で断る', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { enabledUntil: 0 });
    expect(await tryAdmitChat(repo, NOON, returning)).toEqual({ admitted: false, reason: 'disabled' });
    expect(tx).toMatchObject({ gets: 1, sets: 0 });
  });

  it('来館者の上限・全体の上限で断るときは、どちらの文書も書かない', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    // 来館者の上限：今日 30 回使った文書。
    store.set(PATH, { ...onDoc });
    store.set(VISITOR_PATH, { usageDate: '2026-12-11', usageCount: 30 });
    expect(await tryAdmitChat(repo, NOON, returning)).toMatchObject({ admitted: false, reason: 'visitor_daily_limit' });
    expect(tx).toMatchObject({ gets: 2, sets: 0 });
    // 全体の上限：来館者の文書は書かない（無いまま）。
    store.set(PATH, { ...onDoc, dailyLimit: 0 });
    store.delete(VISITOR_PATH);
    expect(await tryAdmitChat(repo, NOON, returning)).toMatchObject({ admitted: false, reason: 'daily_limit' });
    expect(tx).toMatchObject({ gets: 4, sets: 0 });
    expect(store.has(VISITOR_PATH)).toBe(false);
  });

  // 日本時間 2026-12-11 の 0 時の 1 秒前。0 時をまたぐやり直しの試験の「要求を始めた時刻」。
  const BEFORE_MIDNIGHT = Date.parse('2026-12-10T14:59:59.000Z');

  it('0 時の直前に始めた受け付けが、0 時過ぎに書かれた新しい日の全体の文書を読み直したら、書かずに断る', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    // 最初の試行は前の日（12-10）の文書を読む。
    store.set(PATH, { enabledUntil: NOON, usageDate: '2026-12-10', usageCount: 5 });
    // 最初の確定を失敗させ、その間に 0 時過ぎの別の要求が新しい日（12-11）の 1 件目を書いたことにする。
    tx.abortsToInject = 1;
    tx.onAbort = () => store.set(PATH, { enabledUntil: NOON, usageDate: '2026-12-11', usageCount: 1 });
    expect(await tryAdmitChat(repo, BEFORE_MIDNIGHT, returning)).toEqual({ admitted: false, reason: 'invalid' });
    // 新しい日の数を古い日付で上書きしていない。来館者の文書も書いていない。
    expect(store.get(PATH)).toEqual({ enabledUntil: NOON, usageDate: '2026-12-11', usageCount: 1 });
    expect(store.has(VISITOR_PATH)).toBe(false);
    expect(tx).toMatchObject({ attempts: 2, sets: 0 });
  });

  it('0 時の直前に始めた受け付けが、0 時過ぎに書かれた新しい日の来館者の文書を読み直したら、どちらも書かずに断る', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    // 全体の文書は前の日のまま。来館者の文書は最初は前の日。
    store.set(PATH, { enabledUntil: NOON, usageDate: '2026-12-10', usageCount: 5 });
    store.set(VISITOR_PATH, { usageDate: '2026-12-10', usageCount: 3 });
    // 最初の確定を失敗させ、その間に同じ来館者の 0 時過ぎの要求が新しい日の 1 件目を書いたことにする。
    tx.abortsToInject = 1;
    tx.onAbort = () => store.set(VISITOR_PATH, { usageDate: '2026-12-11', usageCount: 1 });
    expect(await tryAdmitChat(repo, BEFORE_MIDNIGHT, returning)).toEqual({ admitted: false, reason: 'invalid' });
    expect(store.get(PATH)).toEqual({ enabledUntil: NOON, usageDate: '2026-12-10', usageCount: 5 });
    expect(store.get(VISITOR_PATH)).toEqual({ usageDate: '2026-12-11', usageCount: 1 });
    expect(tx).toMatchObject({ attempts: 2, sets: 0 });
  });

  it('5 回とも失敗すると例外になり、何も書かない', async () => {
    const { db, store, tx } = createFakeDb();
    const repo = createFirestoreRepositories(db).chatControl;
    store.set(PATH, { ...onDoc });
    // 試行の上限（5 回）を超える数だけ失敗させる。
    tx.abortsToInject = 99;
    await expect(tryAdmitChat(repo, NOON)).rejects.toMatchObject({ code: 10 });
    expect(tx).toMatchObject({ attempts: 5, sets: 0 });
    expect(store.get(PATH)).toEqual(onDoc);
  });
});

// ---- labelCatalog ----

// 足した定番のラベルの文書の Firestore 実装。置き場所・読み書きの回数・やり直しの間にほかの書き込みが入る場合。
describe('labelCatalog (Firestore)', () => {
  // 文書の置き場所（1 つだけ）。
  const PATH = `${ROOT}/labelCatalog/current`;
  // 操作の「今」と、それより前の時刻。
  const NOW = 2_000;
  const BEFORE = 1_000;
  /** 保存済みのラベル 1 個。 */
  const stored = (id: string, value: string, extra: Partial<AddedLabel> = {}): AddedLabel => ({
    id,
    value,
    layer: 'equipment',
    createdAt: BEFORE,
    ...extra,
  });
  /** 保存済みの文書。 */
  const docOf = (...items: AddedLabel[]) => ({ items, updatedAt: BEFORE });
  /** 初期の文書を置いた偽の DB と保存先。between を渡すと、最初の確定を失敗させ、やり直しの前にその文書へ書き換える。 */
  function setup(initial?: Data, between?: Data) {
    const fake = createFakeDb();
    if (initial) fake.store.set(PATH, initial);
    if (between) {
      fake.tx.abortsToInject = 1;
      fake.tx.onAbort = () => fake.store.set(PATH, between);
    }
    return { ...fake, repo: createFirestoreRepositories(fake.db).labelCatalog };
  }

  it('get は文書が無ければ null、あれば生の値を返す。置き場所は kokodoko/default/labelCatalog/current', async () => {
    const { store, repo } = setup();
    expect(await repo.get()).toBeNull();
    store.set(PATH, { items: 'x' });
    expect(await repo.get()).toEqual({ items: 'x' });
  });

  it('足す・直す・消すは、どれも読み取り 1・書き込み 1。断るときと崩れているときは書き込み 0', async () => {
    const { store, repo, tx } = setup(docOf(stored('a', '甲')));
    await addCatalogLabel(repo, { value: '乙', layer: 'equipment' }, NOW);
    expect(tx).toMatchObject({ gets: 1, sets: 1 });
    await updateCatalogLabel(repo, 'a', { description: '説明' }, NOW);
    expect(tx).toMatchObject({ gets: 2, sets: 2 });
    await removeCatalogLabel(repo, 'a', NOW);
    expect(tx).toMatchObject({ gets: 3, sets: 3 });
    // 断るとき：もう無い項目。
    expect(await removeCatalogLabel(repo, 'a', NOW)).toMatchObject({ ok: false, reason: 'not_found' });
    expect(tx).toMatchObject({ gets: 4, sets: 3 });
    // 崩れているとき：やり直しも起こさずに止まる。
    store.set(PATH, { items: [{ id: 'x' }], updatedAt: BEFORE });
    await expect(removeCatalogLabel(repo, 'x', NOW)).rejects.toBeInstanceOf(BrokenLabelCatalogError);
    expect(tx).toMatchObject({ attempts: 5, gets: 5, sets: 3 });
  });

  it('やり直しの間に違う語が足されても、両方残り、自分の分は 1 個だけ。保存した番号と日時は、返した値と同じ', async () => {
    const other = stored('other', '乙');
    const { store, repo, tx } = setup(undefined, docOf(other));
    const result = await addCatalogLabel(repo, { value: '甲', layer: 'equipment' }, NOW);
    if (!result.ok) throw new Error(result.error);
    expect(result.label.createdAt).toBe(NOW);
    expect(store.get(PATH)).toEqual({ items: [other, result.label], updatedAt: NOW });
    expect(tx).toMatchObject({ attempts: 2, sets: 1 });
  });

  it('やり直しの間に同じ語（書き方だけが違う）が足されたら、書かずに断る', async () => {
    const between = docOf(stored('other', 'ＶＲ'));
    const { store, repo, tx } = setup(undefined, between);
    expect(await addCatalogLabel(repo, { value: 'vr', layer: 'equipment' }, NOW)).toMatchObject({
      ok: false,
      reason: 'duplicate',
    });
    expect(store.get(PATH)).toEqual(between);
    expect(tx).toMatchObject({ attempts: 2, sets: 0 });
  });

  it('やり直しの間に上限まで足されたら、書かずに断る', async () => {
    const full = Array.from({ length: MAX_ADDED_LABELS }, (_, i) => stored(`label_${i}`, `足した語${i}`));
    // 最初の試行では、上限まで 1 つ空いている。
    const { store, repo, tx } = setup(docOf(...full.slice(1)), docOf(...full));
    expect(await addCatalogLabel(repo, { value: '甲', layer: 'equipment' }, NOW)).toMatchObject({
      ok: false,
      reason: 'limit',
    });
    expect(store.get(PATH)).toEqual(docOf(...full));
    expect(tx).toMatchObject({ attempts: 2, sets: 0 });
  });

  it('やり直しの間に消された項目は、直しても復活しない', async () => {
    const rest = stored('b', '乙');
    const { store, repo, tx } = setup(docOf(stored('a', '甲'), rest), docOf(rest));
    expect(await updateCatalogLabel(repo, 'a', { description: '新しい説明' }, NOW)).toMatchObject({
      ok: false,
      reason: 'not_found',
    });
    expect(store.get(PATH)).toEqual(docOf(rest));
    expect(tx).toMatchObject({ attempts: 2, sets: 0 });
  });
});
