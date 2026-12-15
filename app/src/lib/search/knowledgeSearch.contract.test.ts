/**
 * KnowledgeSearch の共通試験。同じ試験群をテスト用の実装（memory）と本番用の実装（hybrid）の両方に当て、
 * memory が hybrid と同じ受け答えをすることを固定する。
 *
 * 固定するのは types.ts が定める約束だけ。次の点は実装ごとに設計が違うので確かめない。
 *   - どの文書が当たるか（無関係な文書が返るか、順位、score が付くか）。
 *     そのため、試験は「検索語を含む文書が結果に含まれる／別エリアの文書が含まれない」の形に限る。
 *   - 本文が無いときの upsert（memory は成功し、hybrid は失敗する）。そのため upsert の前に必ず本文を置く。
 *   - upsert が失敗した後の状態（hybrid は保存してから投げ、memory は保存せずに投げる）。
 *     そのため失敗後の検索や findIndexed は確かめない。
 *
 * 試験で使う語は ASCII の固有の単語にする。hybrid の単語の分け方（日本語向けの分割）に結果が左右されないようにするため。
 *
 * 失敗の試験は、実装の外から来た通常の例外（KnowledgeSearchError ではない Error）を実装自身に包ませ、
 * 操作名の入った KnowledgeSearchError になり、元の例外が cause に残ることを確かめる。失敗は実装が実際に依存先を
 * 呼ぶ箇所で起こす。
 *   - hybrid: 索引レコードの保存先（store）を包み、指定したメソッドで 1 回だけ通常の例外を投げさせる。
 *   - memory の search: 本文の読み取り（BlobStore）で 1 回だけ通常の例外を投げさせる。
 *   - memory の upsert・removeBySource・findIndexed: 依存先を呼ばないので failNext で起こす。failNext は操作の中で
 *     通常の例外を投げ、search と同じ包む処理を通る。
 */
import { describe, expect, it } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import type { BlobStore } from '@/lib/blob/types';
import { createHybridKnowledgeSearch } from './hybridKnowledgeSearch';
import { createMemoryKnowledgeSearch } from './memory';
import { createConceptEmbeddingClient } from './testing/conceptEmbeddingClient';
import { createMemoryKnowledgeIndexStore } from './testing/memoryKnowledgeIndexStore';
import { KnowledgeSearchError } from './types';
import type { KnowledgeIndexStore, KnowledgeSearch, UpsertResult } from './types';

// 操作名の型。失敗を起こす操作の指定と、hybrid の失敗点の表のキーに使う。
type Operation = KnowledgeSearchError['operation'];

/** 実装ごとの差（本文の置き方、反映の完了、失敗の起こし方）を吸収する口。 */
interface ContractHarness {
  search: KnowledgeSearch;
  /** BlobStore のキーに本文を置く。 */
  putBody(key: string, text: string): Promise<void>;
  /** upsert の結果として期待する status。 */
  mode: UpsertResult['status'];
  /** accepted の実装で、key の文書の反映を完了させる。indexed の実装では何もしない。 */
  completeIndexing(key: string): void;
  /**
   * 次の 1 回だけ、その操作の中で通常の例外（KnowledgeSearchError ではない Error）を起こす。
   * 戻り値はその例外の message（包まれた後の cause の照合に使う）。
   */
  failNext(op: Operation): string;
}

// 本文を BlobStore に置くときの content type（UTF-8 のテキスト）。
const CONTENT_TYPE = 'text/plain; charset=utf-8';

// 文書の本文を置く BlobStore のキー。add の既定の key で、エリアと docId から決まる。
function keyOf(areaId: string, docId: string): string {
  return `knowledge/${areaId}/${docId}.txt`;
}

// memory の search に注入する失敗の文言。包まれた後の cause の message と照合する。
const BLOB_FAILURE_MESSAGE = 'injected failure: blob getBytes';

/** 次の 1 回だけ、本文の読み取り（getBytes）で通常の例外を投げる BlobStore。 */
function createFailableBlobStore(inner: BlobStore) {
  // true の間、次の getBytes が 1 回だけ失敗する。
  let pending = false;
  // getBytes だけ差し替え、ほかのメソッドは元のまま。失敗は 1 回で戻し、後続の読み取りには影響させない。
  const store: BlobStore = {
    ...inner,
    getBytes: async (key) => {
      if (pending) {
        pending = false;
        throw new Error(BLOB_FAILURE_MESSAGE);
      }
      return inner.getBytes(key);
    },
  };
  return { store, failOnce: () => void (pending = true) };
}

// memory 実装の口。indexOnUpsert で upsert 直後の status が変わるので、両方を別の構成として使う。
function createMemoryHarness(indexOnUpsert: boolean): ContractHarness {
  // 本文は素の blob に置き、search には失敗を注入できる包み側を渡す。
  const blob = createMemoryBlobStore();
  const failable = createFailableBlobStore(blob);
  const search = createMemoryKnowledgeSearch([], { getBlobStore: () => failable.store, indexOnUpsert });
  return {
    search,
    putBody: (key, text) => blob.put(key, text, { contentType: CONTENT_TYPE }),
    mode: indexOnUpsert ? 'indexed' : 'accepted',
    // accepted の実装は取り込みの完了を別に待つので、試験が markIndexed で完了させる。
    completeIndexing: (key) => {
      if (!indexOnUpsert) search.markIndexed(key);
    },
    failNext: (op) => {
      // search は score の無い文書の本文を BlobStore から読むので、そこで失敗させる。
      if (op === 'search') {
        failable.failOnce();
        return BLOB_FAILURE_MESSAGE;
      }
      // ほかの操作は依存先を呼ばないので、失敗の注入で操作の中に通常の例外を起こす。
      const message = `injected failure: memory ${op}`;
      search.failNext(op, message);
      return message;
    },
  };
}

// hybrid の store に注入する失敗の message。メソッド名を入れ、どのメソッドで失敗したかを cause で確かめられるようにする。
function failureMessageOf(name: keyof KnowledgeIndexStore): string {
  return `injected failure: ${name}`;
}

/** 次の 1 回だけ、指定したメソッドを通常の例外（KnowledgeSearchError ではない）で失敗させる store。 */
function createFailableStore(inner: KnowledgeIndexStore) {
  // 失敗を予約したメソッド名。
  const pending = new Set<keyof KnowledgeIndexStore>();
  // 予約されていれば、予約を消して 1 回だけ通常の例外を投げる。無ければ元の実装を呼ぶ。
  const guard =
    <A extends unknown[], R>(name: keyof KnowledgeIndexStore, fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (pending.delete(name)) throw new Error(failureMessageOf(name));
      return fn(...args);
    };
  // KnowledgeIndexStore の全メソッドを guard で包む。包み忘れたメソッドには失敗を注入できない。
  const store: KnowledgeIndexStore = {
    listByAreas: guard('listByAreas', (a) => inner.listByAreas(a)),
    listAll: guard('listAll', () => inner.listAll()),
    findBySourceKeys: guard('findBySourceKeys', (k) => inner.findBySourceKeys(k)),
    get: guard('get', (d) => inner.get(d)),
    save: guard('save', (r) => inner.save(r)),
    delete: guard('delete', (d) => inner.delete(d)),
    getRevisions: guard('getRevisions', (s) => inner.getRevisions(s)),
    bumpRevision: guard('bumpRevision', (s) => inner.bumpRevision(s)),
  };
  return { store, failOnce: (name: keyof KnowledgeIndexStore) => void pending.add(name) };
}

/** 各操作を失敗させる store のメソッド。search は limit が 1 以上の検索で必ず通る revision の読み取りを使う（limit が 0 以下なら読まずに空を返す）。 */
const HYBRID_FAILURE_POINT: Record<Operation, keyof KnowledgeIndexStore> = {
  search: 'getRevisions',
  upsert: 'save',
  remove: 'findBySourceKeys',
  findIndexed: 'findBySourceKeys',
};

// hybrid 実装の口。withEmbedding で埋め込みの有無を切り替える。
function createHybridHarness(withEmbedding: boolean): ContractHarness {
  const blob = createMemoryBlobStore();
  // 索引の保存先は memory 実装を失敗注入の包みに通して渡す。
  const { store, failOnce } = createFailableStore(createMemoryKnowledgeIndexStore());
  const search = createHybridKnowledgeSearch({
    store,
    embedding: withEmbedding ? createConceptEmbeddingClient() : null,
    getBlobStore: () => blob,
    // 実装の通常ログを試験の出力に出さない。
    logger: { info: () => {}, warn: () => {} },
  });
  return {
    search,
    putBody: (key, text) => blob.put(key, text, { contentType: CONTENT_TYPE }),
    // hybrid の upsert は索引の保存まで終えて返るので、常に indexed。反映の完了待ちは要らない。
    mode: 'indexed',
    completeIndexing: () => {},
    // 操作に対応する store のメソッドを 1 回失敗させ、その message を返す。
    failNext: (op) => {
      const name = HYBRID_FAILURE_POINT[op];
      failOnce(name);
      return failureMessageOf(name);
    },
  };
}

// 共通の試験群。setup は試験ごとに新しい実装を返し、試験の間で状態を共有しない。
export function describeKnowledgeSearchContract(label: string, setup: () => ContractHarness): void {
  // 構成（label）ごとに同じ中身の describe を作り、同じ受け答えをすることを確かめる。
  describe(`KnowledgeSearch の共通試験: ${label}`, () => {
    /** 本文を置いて upsert し、accepted の実装なら反映を完了させる。 */
    async function add(h: ContractHarness, docId: string, areaId: string, text: string, key = keyOf(areaId, docId)) {
      await h.putBody(key, text);
      const result = await h.search.upsert({ docId, areaId, source: { key } });
      h.completeIndexing(key);
      return { key, result };
    }

    // 検索して docId だけ取り出す。areaId が undefined のときはキーごと省き、省略した検索と同じ形にする。
    async function searchIds(h: ContractHarness, text: string, areaId?: string, limit = 10): Promise<string[]> {
      const hits = await h.search.search({ text, ...(areaId !== undefined ? { areaId } : {}), limit });
      return hits.map((x) => x.docId);
    }

    it('areaId を指定すると、そのエリアと全体共通の文書だけが返る', async () => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha');
      await add(h, 'docB', 'areaB', 'alpha');
      await add(h, 'docG', GLOBAL_AREA_ID, 'alpha');

      const ids = await searchIds(h, 'alpha', 'areaA');

      // 指定エリアと全体共通の文書は含まれ、別エリアの文書は含まれない。
      expect(ids).toContain('docA');
      expect(ids).toContain('docG');
      expect(ids).not.toContain('docB');
    });

    it('areaId を省略すると、すべてのエリアの文書が対象になる', async () => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha');
      await add(h, 'docB', 'areaB', 'alpha');
      await add(h, 'docG', GLOBAL_AREA_ID, 'alpha');

      const ids = await searchIds(h, 'alpha');

      // 3 つのエリア（全体共通を含む）の文書がすべて含まれる。
      expect(ids).toEqual(expect.arrayContaining(['docA', 'docB', 'docG']));
    });

    // 表: limit が 0 と負数。
    it.each([0, -1])('limit が %i なら空を返す', async (limit) => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha');

      // エリア指定の有無にかかわらず、結果は空。
      expect(await h.search.search({ text: 'alpha', areaId: 'areaA', limit })).toEqual([]);
      expect(await h.search.search({ text: 'alpha', limit })).toEqual([]);
    });

    it('返す件数は limit を超えない', async () => {
      const h = setup();
      await add(h, 'doc1', 'areaA', 'alpha');
      await add(h, 'doc2', 'areaA', 'alpha');
      await add(h, 'doc3', 'areaA', 'alpha');

      const hits = await h.search.search({ text: 'alpha', areaId: 'areaA', limit: 2 });

      // limit を超えず、かつ 0 件にもならない（常に空を返す実装で通らないようにする）。
      expect(hits.length).toBeLessThanOrEqual(2);
      expect(hits.length).toBeGreaterThan(0);
    });

    it('同じ docId の upsert は置き換え、古い key は索引から消え、同じ docId が重複しない', async () => {
      const h = setup();
      const first = await add(h, 'docA', 'areaA', 'alpha', 'knowledge/areaA/first.txt');
      const second = await add(h, 'docA', 'areaA', 'bravo', 'knowledge/areaA/second.txt');

      const bravoIds = await searchIds(h, 'bravo', 'areaA');
      const indexed = await h.search.findIndexed([{ key: first.key }, { key: second.key }]);

      // 古い本文の語で当たらないことは確かめない。埋め込みありの hybrid は語が合わない文書も返す設計のため。
      // 置き換わったことは、古い key が findIndexed に出ないことで確かめる。
      expect(bravoIds.filter((id) => id === 'docA')).toHaveLength(1);
      expect(indexed.has(first.key)).toBe(false);
      expect(indexed.has(second.key)).toBe(true);
    });

    it('同じ docId を別のエリアで upsert すると移動し、元のエリアの検索には出ない', async () => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha', 'knowledge/shared/docA.txt');
      await add(h, 'docA', 'areaB', 'alpha', 'knowledge/shared/docA.txt');

      // 元のエリアの検索には出ず、移動先のエリアの検索には出る。
      expect(await searchIds(h, 'alpha', 'areaA')).not.toContain('docA');
      expect(await searchIds(h, 'alpha', 'areaB')).toContain('docA');
    });

    it('removeBySource は消した件数を返し、消した文書は検索にも findIndexed にも出ない', async () => {
      const h = setup();
      const { key } = await add(h, 'docA', 'areaA', 'alpha');
      await add(h, 'docB', 'areaA', 'alpha');

      // 消した件数は 1。
      expect(await h.search.removeBySource({ key })).toBe(1);

      // 消した文書は、検索（エリア指定あり・なし）にも findIndexed にも出ない。
      expect(await searchIds(h, 'alpha', 'areaA')).not.toContain('docA');
      expect(await searchIds(h, 'alpha')).not.toContain('docA');
      expect((await h.search.findIndexed([{ key }])).has(key)).toBe(false);
      // 他の文書は残る
      expect(await searchIds(h, 'alpha', 'areaA')).toContain('docB');
    });

    it('removeBySource は該当が無ければ 0 を返し、同じ key をもう一度消しても 0', async () => {
      const h = setup();
      const { key } = await add(h, 'docA', 'areaA', 'alpha');

      // 該当なしは 0、初回の削除は 1、同じ key の再削除は 0。
      expect(await h.search.removeBySource({ key: 'knowledge/areaA/unknown.txt' })).toBe(0);
      expect(await h.search.removeBySource({ key })).toBe(1);
      expect(await h.search.removeBySource({ key })).toBe(0);
    });

    it('findIndexed は渡した key の部分集合を返す', async () => {
      const h = setup();
      const a = await add(h, 'docA', 'areaA', 'alpha');
      const b = await add(h, 'docB', 'areaB', 'bravo');
      await add(h, 'docC', 'areaA', 'charlie');
      const unknown = 'knowledge/areaA/unknown.txt';

      const found = await h.search.findIndexed([{ key: a.key }, { key: b.key }, { key: unknown }]);

      // 渡した key のうち索引にあるものだけが返り、未知の key は含まれない。
      expect([...found].sort()).toEqual([a.key, b.key].sort());
      expect(found.has(unknown)).toBe(false);
    });

    it('findIndexed は空の入力には空を返す', async () => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha');

      // 空の入力には空の集合を返す。
      expect((await h.search.findIndexed([])).size).toBe(0);
    });

    it('upsert の結果の status は実装の設定どおりで、反映の完了後は findIndexed と検索に出る', async () => {
      const h = setup();
      const { key, result } = await add(h, 'docA', 'areaA', 'alpha');

      // status は実装の設定どおり。反映の完了後は findIndexed と検索の両方に出る。
      expect(result.status).toBe(h.mode);
      expect((await h.search.findIndexed([{ key }])).has(key)).toBe(true);
      expect(await searchIds(h, 'alpha', 'areaA')).toContain('docA');
    });

    // 表: 失敗を起こす操作。操作ごとの注入方法は harness の failNext が吸収する。
    it.each<Operation>(['search', 'upsert', 'remove', 'findIndexed'])(
      '%s の中で起きた通常の例外は、操作名の入った KnowledgeSearchError に包まれ、元の例外が cause に残る',
      async (op) => {
        const h = setup();
        const key = keyOf('areaA', 'docA');
        // 失敗させる前に本文を置く（upsert の本文なし失敗と区別するため）。
        await add(h, 'docA', 'areaA', 'alpha', key);
        const causeMessage = h.failNext(op);

        // 操作名に対応する公開メソッドを 1 回呼ぶ。
        const run = (): Promise<unknown> => {
          switch (op) {
            case 'search':
              return h.search.search({ text: 'alpha', areaId: 'areaA', limit: 10 });
            case 'upsert':
              return h.search.upsert({ docId: 'docA', areaId: 'areaA', source: { key } });
            case 'remove':
              return h.search.removeBySource({ key });
            case 'findIndexed':
              return h.search.findIndexed([{ key }]);
          }
        };

        // 例外を投げさせず値として受け取り、包まれ方を expect で調べる。
        const error: unknown = await run().then(
          () => null,
          (e: unknown) => e,
        );

        // 包まれずに通常の例外のまま出たら、ここで落ちる。
        expect(error).toBeInstanceOf(KnowledgeSearchError);
        expect((error as KnowledgeSearchError).operation).toBe(op);
        // cause は実装の外で起きた元の例外（KnowledgeSearchError ではない通常の Error）。
        const cause = (error as KnowledgeSearchError).cause;
        expect(cause).toBeInstanceOf(Error);
        expect(cause).not.toBeInstanceOf(KnowledgeSearchError);
        expect((cause as Error).message).toBe(causeMessage);
      },
    );

    it('score は undefined か 0〜1 の数', async () => {
      const h = setup();
      await add(h, 'docA', 'areaA', 'alpha');
      await add(h, 'docG', GLOBAL_AREA_ID, 'alpha');

      const hits = await h.search.search({ text: 'alpha', areaId: 'areaA', limit: 10 });

      // 結果が空だと下のループが何も確かめないので、1 件以上あることを先に確かめる。
      expect(hits.length).toBeGreaterThan(0);
      // score が付く場合だけ範囲を確かめる（付かない場合は undefined）。
      for (const hit of hits) {
        if (hit.score === undefined) continue;
        expect(hit.score).toBeGreaterThanOrEqual(0);
        expect(hit.score).toBeLessThanOrEqual(1);
      }
    });
  });
}

// 同じ試験群を 4 つの構成に当てる。memory は upsert 後の status が indexed と accepted の 2 通り、hybrid は埋め込みなし・ありの 2 通り。
describeKnowledgeSearchContract('memory（upsert は indexed）', () => createMemoryHarness(true));
describeKnowledgeSearchContract('memory（既定。upsert は accepted）', () => createMemoryHarness(false));
describeKnowledgeSearchContract('hybrid（埋め込みなし）', () => createHybridHarness(false));
describeKnowledgeSearchContract('hybrid（埋め込みあり）', () => createHybridHarness(true));
