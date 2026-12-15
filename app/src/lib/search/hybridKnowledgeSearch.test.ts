import { describe, expect, it, vi } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { EmbeddingError } from '@/lib/embedding/types';
import type { EmbeddingClient } from '@/lib/embedding/types';
import {
  ALL_SCOPE,
  DEFAULT_CACHE_TTL_MS,
  DOCUMENT_EMBED_MAX_CHARS,
  EMBEDDING_FAILED_MESSAGE,
  MAX_CACHED_SCOPES,
  createHybridKnowledgeSearch,
} from './hybridKnowledgeSearch';
import type { HybridKnowledgeSearchOptions } from './hybridKnowledgeSearch';
import { NEUTRAL_MESSAGES } from './messages';
import { contentHash, normalize } from './text';
import { KnowledgeSearchError } from './types';
import type { KnowledgeIndexRecord } from './types';
import { createConceptEmbeddingClient } from './testing/conceptEmbeddingClient';
import { createMemoryKnowledgeIndexStore } from './testing/memoryKnowledgeIndexStore';

const CONTENT_TYPE = 'text/plain; charset=utf-8';

type Payload = { event: string; [key: string]: unknown };

interface SetupOptions {
  embedding?: EmbeddingClient | null;
  now?: () => number;
  cacheTtlMs?: number;
  maxCachedScopes?: number;
  seed?: KnowledgeIndexRecord[];
}

function setup(options: SetupOptions = {}) {
  const blob = createMemoryBlobStore();
  const store = createMemoryKnowledgeIndexStore(options.seed);
  const embedding = options.embedding === undefined ? createConceptEmbeddingClient() : options.embedding;
  const logger = { info: vi.fn((_p: Payload) => {}), warn: vi.fn((_p: Payload) => {}) };
  const searchOptions: HybridKnowledgeSearchOptions = {
    store,
    embedding,
    getBlobStore: () => blob,
    logger,
    ...(options.now ? { now: options.now } : {}),
    ...(options.cacheTtlMs !== undefined ? { cacheTtlMs: options.cacheTtlMs } : {}),
    ...(options.maxCachedScopes !== undefined ? { maxCachedScopes: options.maxCachedScopes } : {}),
  };
  const search = createHybridKnowledgeSearch(searchOptions);

  const keyOf = (areaId: string, docId: string) => `knowledge/${areaId}/${docId}.txt`;
  async function putBody(areaId: string, docId: string, title: string, content: string) {
    const key = keyOf(areaId, docId);
    await blob.put(key, `${title}\n\n${content}\n`, { contentType: CONTENT_TYPE });
    return key;
  }
  async function add(docId: string, areaId: string, title: string, content: string) {
    const key = await putBody(areaId, docId, title, content);
    return search.upsert({ docId, areaId, source: { key } });
  }
  const events = (level: 'info' | 'warn', event: string): Payload[] =>
    logger[level].mock.calls.map(([p]) => p).filter((p) => p.event === event);

  return { blob, store, embedding, logger, search, keyOf, putBody, add, events };
}

/** 文書の埋め込みで直接作るレコード（モデル不一致などの再現用）。 */
function record(
  docId: string,
  areaId: string,
  text: string,
  embedding?: KnowledgeIndexRecord['embedding'],
): KnowledgeIndexRecord {
  return {
    docId,
    areaId,
    sourceKey: `knowledge/${areaId}/${docId}.txt`,
    text,
    contentHash: contentHash(normalize(text)),
    ...(embedding ? { embedding } : {}),
    updatedAt: 0,
  };
}

const ids = (hits: Array<{ docId: string }>) => hits.map((h) => h.docId);

describe('createHybridKnowledgeSearch: search の契約', () => {
  async function seedAreas(embedding: EmbeddingClient | null = null) {
    const ctx = setup({ embedding });
    await ctx.add('a1-doc', 'a1', 'トイレ', '1 階の奥にあります');
    await ctx.add('a2-doc', 'a2', 'トイレ', '2 階の階段横にあります');
    await ctx.add('g-doc', GLOBAL_AREA_ID, 'トイレの使い方', '共通の注意');
    return ctx;
  }

  it('areaId を指定したら、そのエリアと GLOBAL_AREA_ID のものだけを返す', async () => {
    const { search } = await seedAreas();
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 10 });
    expect(ids(hits).sort()).toEqual(['a1-doc', 'g-doc']);
  });

  it('埋め込みありでも、スコープの外の文書は返さない', async () => {
    const { search } = await seedAreas(createConceptEmbeddingClient());
    const hits = await search.search({ text: 'お手洗い', areaId: 'a2', limit: 10 });
    expect(ids(hits).sort()).toEqual(['a2-doc', 'g-doc']);
  });

  it('areaId が GLOBAL_AREA_ID なら _global のものだけ', async () => {
    const { search } = await seedAreas();
    expect(ids(await search.search({ text: 'トイレ', areaId: GLOBAL_AREA_ID, limit: 10 }))).toEqual(['g-doc']);
  });

  it('areaId を省略したら全件が対象', async () => {
    const { search } = await seedAreas();
    expect(ids(await search.search({ text: 'トイレ', limit: 10 })).sort()).toEqual(['a1-doc', 'a2-doc', 'g-doc']);
  });

  it('limit 件まで返す。0 なら空', async () => {
    const { search } = await seedAreas();
    expect(await search.search({ text: 'トイレ', limit: 2 })).toHaveLength(2);
    expect(await search.search({ text: 'トイレ', limit: 0 })).toEqual([]);
  });

  it('BM25 と cosine の両方で上位の文書が先に来る', async () => {
    const { search, add } = setup();
    await add('shop', 'a1', '売店', '2 階にあります。トイレの隣');
    await add('toilet', 'a1', 'トイレ', '1 階の奥にあります');
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 2 });
    expect(ids(hits)).toEqual(['toilet', 'shop']);
    expect(hits[0].score).toBeGreaterThan(hits[1].score ?? 1);
  });

  it('score は cosine を 0〜1 に丸めた値。無関係な文書は低い', async () => {
    const { search, add } = setup();
    await add('toilet', 'a1', 'トイレ', '1 階の奥');
    await add('shop', 'a1', '売店', 'お土産があります');
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 });
    const byId = Object.fromEntries(hits.map((h) => [h.docId, h.score]));
    expect(byId.toilet).toBeGreaterThan(0.9);
    expect(byId.toilet).toBeLessThanOrEqual(1);
    expect(byId.shop).toBeGreaterThanOrEqual(0);
    expect(byId.shop).toBeLessThan(0.3);
  });

  it('埋め込みなしで語が 1 つも当たらなければ空', async () => {
    const { search } = await seedAreas();
    expect(await search.search({ text: 'エレベーター', limit: 5 })).toEqual([]);
  });
});

describe('createHybridKnowledgeSearch: indexer の契約', () => {
  it('upsert は indexed を返し、すぐ検索できる', async () => {
    const { search, add } = setup();
    expect(await add('d1', 'a1', 'トイレ', '1 階')).toEqual({ status: 'indexed', embedding: 'created' });
    expect(ids(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 }))).toEqual(['d1']);
  });

  it('upsert は同じ docId を置き換える（エリアの移動を含む）', async () => {
    const { search, add, store } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    expect(ids(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 }))).toEqual(['d1']);

    await add('d1', 'a2', '売店', '2 階');
    expect(store.dump().map((r) => [r.docId, r.areaId, r.sourceKey])).toEqual([
      ['d1', 'a2', 'knowledge/a2/d1.txt'],
    ]);
    // 移動前のエリアのキャッシュも捨てる
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([]);
    expect(await search.search({ text: 'トイレ', areaId: 'a2', limit: 3 })).toEqual([]);
    expect(ids(await search.search({ text: '売店', areaId: 'a2', limit: 3 }))).toEqual(['d1']);
  });

  it('エリアの移動の upsert は、新・旧・_all の revision を 1 回ずつ上げる（_all は 1 回だけ）', async () => {
    const { add, store } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    const bump = vi.spyOn(store, 'bumpRevision');
    await add('d1', 'a2', '売店', '2 階');
    expect(bump.mock.calls.map(([scope]) => scope).sort()).toEqual(['a1', 'a2', ALL_SCOPE].sort());
    expect(store.revisions()).toEqual({ a1: 2, a2: 1, [ALL_SCOPE]: 2 });
  });

  it('removeBySource は key が一致するレコードをすべて消して件数を返す。無ければ 0', async () => {
    const { search, store, putBody } = setup({ embedding: null });
    const key = await putBody('a1', 'd1', 'トイレ', '1 階');
    await search.upsert({ docId: 'd1', areaId: 'a1', source: { key } });
    await search.upsert({ docId: 'legacy', areaId: 'a1', source: { key } });
    const otherKey = await putBody('a1', 'd2', 'トイレ', '2 階');
    await search.upsert({ docId: 'd2', areaId: 'a1', source: { key: otherKey } });
    expect(ids(await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 }))).toHaveLength(3);

    expect(await search.removeBySource({ key })).toBe(2);
    expect(await search.removeBySource({ key })).toBe(0);
    expect(store.dump().map((r) => r.docId)).toEqual(['d2']);
    expect(ids(await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 }))).toEqual(['d2']);
  });

  it('findIndexed は渡した key のうち索引にあるものだけを返す', async () => {
    const { search, add, keyOf } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    await add('d3', 'a1', '売店', '2 階');
    const found = await search.findIndexed([{ key: keyOf('a1', 'd1') }, { key: 'k/missing' }]);
    expect([...found]).toEqual([keyOf('a1', 'd1')]);
    expect((await search.findIndexed([])).size).toBe(0);
  });

  it('本文が無ければ KnowledgeSearchError（中立な文言）で、何も保存しない', async () => {
    const { search, store, embedding } = setup();
    const err = await search
      .upsert({ docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/none.txt' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'upsert', message: NEUTRAL_MESSAGES.upsert });
    expect(store.dump()).toEqual([]);
    expect((embedding as ReturnType<typeof createConceptEmbeddingClient>).calls).toEqual([]);
  });

  it('保存先の失敗は KnowledgeSearchError（中立な文言）に包み、cause に元の例外を入れる', async () => {
    const { search, store, add } = setup();
    const boom = new Error('firestore down');
    vi.spyOn(store, 'save').mockRejectedValueOnce(boom);
    const err = await add('d1', 'a1', 'トイレ', '1 階').catch((e: unknown) => e);
    expect(err).toMatchObject({ operation: 'upsert', message: NEUTRAL_MESSAGES.upsert, cause: boom });

    vi.spyOn(store, 'findBySourceKeys').mockRejectedValueOnce(boom);
    await expect(search.removeBySource({ key: 'k' })).rejects.toMatchObject({
      operation: 'remove',
      message: NEUTRAL_MESSAGES.remove,
    });
    vi.spyOn(store, 'findBySourceKeys').mockRejectedValueOnce(boom);
    await expect(search.findIndexed([{ key: 'k' }])).rejects.toMatchObject({
      operation: 'findIndexed',
      message: NEUTRAL_MESSAGES.findIndexed,
    });
  });

  it('search の保存先の失敗は KnowledgeSearchError（search）', async () => {
    const { search, store } = setup();
    const boom = new Error('list failed');
    vi.spyOn(store, 'listByAreas').mockRejectedValueOnce(boom);
    const err = await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'search', message: NEUTRAL_MESSAGES.search, cause: boom });

    vi.spyOn(store, 'getRevisions').mockRejectedValueOnce(boom);
    await expect(search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).rejects.toMatchObject({
      operation: 'search',
    });
    vi.spyOn(store, 'listAll').mockRejectedValueOnce(boom);
    await expect(search.search({ text: 'トイレ', limit: 3 })).rejects.toMatchObject({ operation: 'search' });
    // 失敗はキャッシュしない
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([]);
  });
});

describe('createHybridKnowledgeSearch: 日本語', () => {
  async function seedFacility(embedding: EmbeddingClient | null) {
    const ctx = setup({ embedding });
    await ctx.add('parking-fee', 'a1', '駐車場の料金', '1 時間 200 円です。最大 1,000 円');
    await ctx.add('parking-place', 'a1', '駐車場の場所', '正面玄関の横にあります');
    await ctx.add('admission', 'a1', '入館料金', '大人 500 円、子ども無料');
    await ctx.add('hours', 'a1', '営業時間', '9 時から 17 時まで。閉館は 17 時です');
    await ctx.add('holiday', 'a1', '休館日', '毎週月曜日は休みです');
    await ctx.add('toilet', 'a1', 'トイレ', '1 階の奥にあります');
    return ctx;
  }

  it.each([['埋め込みなし', null], ['埋め込みあり', 'concept']] as const)(
    '「駐車場 料金」で駐車場の料金の文書が 1 位（%s）',
    async (_label, kind) => {
      const { search } = await seedFacility(kind === null ? null : createConceptEmbeddingClient());
      const hits = await search.search({ text: '駐車場 料金', areaId: 'a1', limit: 3 });
      expect(hits[0].docId).toBe('parking-fee');
      expect(ids(hits)).toEqual(expect.arrayContaining(['parking-place']));
    },
  );

  it.each([['埋め込みなし', null], ['埋め込みあり', 'concept']] as const)(
    '「閉館時間は何時までですか」で営業時間の文書が 1 位（%s）',
    async (_label, kind) => {
      const { search } = await seedFacility(kind === null ? null : createConceptEmbeddingClient());
      const hits = await search.search({ text: '閉館時間は何時までですか', areaId: 'a1', limit: 3 });
      expect(hits[0].docId).toBe('hours');
    },
  );

  it('全角・半角カナの質問でも当たる', async () => {
    const { search } = await seedFacility(null);
    expect((await search.search({ text: 'ﾄｲﾚ', areaId: 'a1', limit: 1 }))[0].docId).toBe('toilet');
  });

  it('語が一致しなくても、埋め込みで「お手洗い」から「トイレ」の文書を引く', async () => {
    const { search, events } = await seedFacility(createConceptEmbeddingClient());
    const hits = await search.search({ text: 'お手洗いはどこですか', areaId: 'a1', limit: 3 });
    expect(hits[0].docId).toBe('toilet');
    expect(hits[0].score).toBeGreaterThan(0.9);
    const log = events('info', 'knowledge_search.hybrid').at(-1);
    expect(log).toMatchObject({ mode: 'hybrid' });
    expect((log?.top as Array<Record<string, unknown>>)[0]).toMatchObject({
      docId: 'toilet',
      bm25Rank: null,
      vecRank: 1,
    });
  });

  it('埋め込みなしでは「お手洗い」から「トイレ」は引けない（対照）', async () => {
    const { search } = await seedFacility(null);
    const hits = await search.search({ text: 'お手洗いはどこですか', areaId: 'a1', limit: 3 });
    expect(ids(hits)).not.toContain('toilet');
  });
});

describe('createHybridKnowledgeSearch: 埋め込み', () => {
  it('文書は document、質問は query で埋め込み、文書は先頭 DOCUMENT_EMBED_MAX_CHARS 文字で切る', async () => {
    const client = createConceptEmbeddingClient();
    const { search, add } = setup({ embedding: client });
    await add('long', 'a1', 'トイレ', 'あ'.repeat(DOCUMENT_EMBED_MAX_CHARS * 2));
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 1 });
    expect(client.calls.map((c) => c.purpose)).toEqual(['document', 'query']);
    expect(client.calls[0].texts[0]).toHaveLength(DOCUMENT_EMBED_MAX_CHARS);
    expect(client.calls[1].texts).toEqual(['トイレ']);
  });

  it('内容ハッシュ・モデル・次元が一致すれば埋め込みを再利用する（空白だけの違いも再利用）', async () => {
    const client = createConceptEmbeddingClient();
    const { add, putBody, search, store } = setup({ embedding: client });
    expect(await add('d1', 'a1', 'トイレ', '1 階')).toMatchObject({ embedding: 'created' });
    expect(await add('d1', 'a1', 'トイレ', '1 階')).toEqual({ status: 'indexed', embedding: 'reused' });
    const key = await putBody('a1', 'd1', 'トイレ', '1   階 ');
    expect(await search.upsert({ docId: 'd1', areaId: 'a1', source: { key } })).toMatchObject({
      embedding: 'reused',
    });
    expect(client.calls.filter((c) => c.purpose === 'document')).toHaveLength(1);
    expect(store.dump()[0].embedding).toMatchObject({ model: 'concept-test-model', dims: 6 });

    expect(await add('d1', 'a1', 'トイレ', '2 階')).toMatchObject({ embedding: 'created' });
    expect(client.calls.filter((c) => c.purpose === 'document')).toHaveLength(2);
  });

  it('モデルが変われば作り直す', async () => {
    const blobAndStore = setup({ embedding: createConceptEmbeddingClient({ model: 'old' }) });
    await blobAndStore.add('d1', 'a1', 'トイレ', '1 階');
    const next = createConceptEmbeddingClient({ model: 'new' });
    const search2 = createHybridKnowledgeSearch({
      store: blobAndStore.store,
      embedding: next,
      getBlobStore: () => blobAndStore.blob,
      logger: blobAndStore.logger,
    });
    const key = blobAndStore.keyOf('a1', 'd1');
    expect(await search2.upsert({ docId: 'd1', areaId: 'a1', source: { key } })).toMatchObject({
      embedding: 'created',
    });
    expect(blobAndStore.store.dump()[0].embedding?.model).toBe('new');
  });
});

describe('createHybridKnowledgeSearch: 縮退', () => {
  it('質問の埋め込みに失敗したら BM25 だけで返し、score は undefined、warn を出す', async () => {
    const client = createConceptEmbeddingClient();
    const { search, add, events } = setup({ embedding: client });
    await add('toilet', 'a1', 'トイレ', '1 階の奥');
    await add('shop', 'a1', '売店', '2 階');
    client.failNext('rate_limit');
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(hits).toEqual([{ docId: 'toilet' }]);
    expect(hits[0]).not.toHaveProperty('score');
    expect(events('warn', 'knowledge_search.embedding_failed')).toEqual([
      expect.objectContaining({ kind: 'rate_limit', purpose: 'query', model: 'concept-test-model' }),
    ]);
    expect(events('info', 'knowledge_search.hybrid').at(-1)).toMatchObject({ mode: 'bm25_only' });
  });

  it('embedding_failed の warn に status と cause の先頭 300 文字を出す（利用者向けの文言は変えない）', async () => {
    const client = createConceptEmbeddingClient();
    const { search, add, events } = setup({ embedding: client });
    await add('toilet', 'a1', 'トイレ', '1 階の奥');
    const detail = `{"error":{"code":404,"message":"Publisher model not found"}}${'x'.repeat(400)}`;
    vi.spyOn(client, 'embed').mockRejectedValueOnce(
      new EmbeddingError('unknown', '埋め込みサービスの呼び出しに失敗しました', { status: 404, cause: new Error(detail) }),
    );
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([{ docId: 'toilet' }]);
    expect(events('warn', 'knowledge_search.embedding_failed').at(-1)).toMatchObject({
      kind: 'unknown',
      status: 404,
      error: '埋め込みサービスの呼び出しに失敗しました',
      cause: detail.slice(0, 300),
    });

    // status も cause も無ければ出さない
    client.failNext('rate_limit');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    const last = events('warn', 'knowledge_search.embedding_failed').at(-1);
    expect(last).not.toHaveProperty('status');
    expect(last).not.toHaveProperty('cause');
  });

  it('EmbeddingError 以外の失敗も kind: unknown で BM25 だけに落とす', async () => {
    const client = createConceptEmbeddingClient();
    const { search, add, events } = setup({ embedding: client });
    await add('toilet', 'a1', 'トイレ', '1 階の奥');
    vi.spyOn(client, 'embed').mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([{ docId: 'toilet' }]);
    expect(events('warn', 'knowledge_search.embedding_failed').at(-1)).toMatchObject({ kind: 'unknown' });
  });

  it('upsert の埋め込みに失敗したら、ベクトルなしで保存して revision を上げてから throw する', async () => {
    const client = createConceptEmbeddingClient();
    const { search, add, store, events } = setup({ embedding: client });
    await add('shop', 'a1', '売店', 'お土産');
    client.failNext('quota');
    const err = await add('toilet', 'a1', 'トイレ', '1 階の奥').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'upsert', message: EMBEDDING_FAILED_MESSAGE });
    expect((err as KnowledgeSearchError).cause).toBeInstanceOf(EmbeddingError);
    expect(events('warn', 'knowledge_search.embedding_failed').at(-1)).toMatchObject({
      kind: 'quota',
      purpose: 'document',
      docId: 'toilet',
    });

    const saved = store.dump().find((r) => r.docId === 'toilet');
    expect(saved).toBeDefined();
    expect(saved?.embedding).toBeUndefined();
    expect(store.revisions().a1).toBe(2);

    // BM25 では検索でき、ベクトルの無い文書の score は undefined（足切りされない）
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(hits).toContainEqual({ docId: 'toilet' });
    expect(hits.find((h) => h.docId === 'toilet')).not.toHaveProperty('score');
    expect(events('info', 'knowledge_search.index_loaded').at(-1)).toMatchObject({ vectorMissing: 1 });
  });

  it('embedding が null なら埋め込みを作らず（none）、score はすべて undefined', async () => {
    const { search, add, store, events } = setup({ embedding: null });
    expect(await add('d1', 'a1', 'トイレ', '1 階')).toEqual({ status: 'indexed', embedding: 'none' });
    expect(store.dump()[0].embedding).toBeUndefined();
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(hits).toEqual([{ docId: 'd1' }]);
    expect(events('info', 'knowledge_search.hybrid').at(-1)).toMatchObject({ mode: 'bm25_only', embedMs: null });
  });

  it('embedding が null でも、内容ハッシュが一致すれば保存済みのベクトルを引き継いで保存する（embedding は none）', async () => {
    const vec = { model: 'concept-test-model', dims: 2, vector: [1, 0] };
    const seed = [record('d1', 'a1', 'トイレ\n\n1 階\n', vec)];
    const { add, store } = setup({ embedding: null, seed });
    expect(await add('d1', 'a1', 'トイレ', '1 階')).toEqual({ status: 'indexed', embedding: 'none' });
    expect(store.dump()[0].embedding).toEqual(vec);
    // 内容が変われば引き継がない
    await add('d1', 'a1', 'トイレ', '2 階');
    expect(store.dump()[0].embedding).toBeUndefined();
  });

  it('embedding が null なら保存済みのベクトルがあっても使わない', async () => {
    const seed = [record('d1', 'a1', 'トイレ\n\n1 階\n', { model: 'm', dims: 2, vector: [1, 0] })];
    const { search } = setup({ embedding: null, seed });
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([{ docId: 'd1' }]);
  });
});

describe('createHybridKnowledgeSearch: モデルの不一致', () => {
  it('モデル名が違うベクトルは「無い」扱いにし、件数を warn に出す', async () => {
    const seed = [record('old', 'a1', 'トイレ\n\n2 階\n', { model: 'old-model', dims: 6, vector: [1, 0, 0, 0, 0, 0.1] })];
    const { search, add, events } = setup({ seed });
    await add('new', 'a1', 'トイレ', '1 階');
    const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(hits.find((h) => h.docId === 'old')).toEqual({ docId: 'old' });
    expect(hits.find((h) => h.docId === 'new')?.score).toBeGreaterThan(0.9);
    expect(events('warn', 'knowledge_search.vector_mismatch')).toEqual([
      expect.objectContaining({ scope: 'a1+_global', count: 1, model: 'concept-test-model' }),
    ]);
    expect(events('info', 'knowledge_search.index_loaded').at(-1)).toMatchObject({ vectorMismatch: 1 });
  });

  it('dimensions を指定したクライアントでは、次元の違うベクトルを「無い」扱いにする', async () => {
    const seed = [record('short', 'a1', 'トイレ\n\n2 階\n', { model: 'concept-test-model', dims: 3, vector: [1, 0, 0] })];
    const { search, events } = setup({ seed, embedding: createConceptEmbeddingClient({ dimensions: 6 }) });
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([{ docId: 'short' }]);
    expect(events('warn', 'knowledge_search.vector_mismatch')).toHaveLength(1);
  });

  it('dimensions が未指定なら、質問のベクトルと長さの違うベクトルを使わない（warn は索引ごとに 1 回）', async () => {
    const seed = [record('short', 'a1', 'トイレ\n\n2 階\n', { model: 'concept-test-model', dims: 3, vector: [1, 0, 0] })];
    const { search, events } = setup({ seed });
    expect(await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 })).toEqual([{ docId: 'short' }]);
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(events('warn', 'knowledge_search.vector_mismatch')).toEqual([
      expect.objectContaining({ count: 1, queryDims: 6 }),
    ]);
  });
});

describe('createHybridKnowledgeSearch: キャッシュ', () => {
  it('revision が同じなら listByAreas を呼ばずに再利用する（revision は毎回読む）', async () => {
    const { search, add, store, events } = setup();
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    const revisions = vi.spyOn(store, 'getRevisions');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await search.search({ text: '売店', areaId: 'a1', limit: 3 });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(['a1', GLOBAL_AREA_ID]);
    expect(revisions).toHaveBeenCalledTimes(2);
    expect(events('info', 'knowledge_search.hybrid').map((p) => p.cache)).toEqual(['rebuilt', 'hit']);
  });

  it('別のプロセスが revision を上げたら作り直す（_global の加算も含む）', async () => {
    const { search, add, store } = setup();
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await store.bumpRevision('a1');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await store.bumpRevision(GLOBAL_AREA_ID);
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await store.bumpRevision('a2');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('upsert と removeBySource の後は作り直し、新しい内容が見える', async () => {
    const { search, add, store, keyOf } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    expect(ids(await search.search({ text: '売店', areaId: 'a1', limit: 3 }))).toEqual([]);
    await add('d2', 'a1', '売店', '2 階');
    expect(ids(await search.search({ text: '売店', areaId: 'a1', limit: 3 }))).toEqual(['d2']);
    await search.removeBySource({ key: keyOf('a1', 'd2') });
    expect(ids(await search.search({ text: '売店', areaId: 'a1', limit: 3 }))).toEqual([]);
    expect(store.revisions()).toEqual({ a1: 3, [ALL_SCOPE]: 3 });
  });

  it('revision の加算に失敗しても warn で続行し、自分のキャッシュは捨てる（_global なら全スコープ）', async () => {
    const { search, add, store, events } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    await add('d2', 'a2', 'トイレ', '2 階');
    await search.search({ text: '売店', areaId: 'a1', limit: 3 });
    await search.search({ text: '売店', areaId: 'a2', limit: 3 });
    const list = vi.spyOn(store, 'listByAreas');
    vi.spyOn(store, 'bumpRevision').mockRejectedValueOnce(new Error('bump failed'));

    expect(await add('g1', GLOBAL_AREA_ID, '売店', '共通')).toEqual({ status: 'indexed', embedding: 'none' });
    expect(events('warn', 'knowledge_search.revision_bump_failed')).toEqual([
      expect.objectContaining({ scope: GLOBAL_AREA_ID }),
    ]);
    expect(ids(await search.search({ text: '売店', areaId: 'a1', limit: 3 }))).toEqual(['g1']);
    expect(ids(await search.search({ text: '売店', areaId: 'a2', limit: 3 }))).toEqual(['g1']);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('TTL（既定 10 分）を過ぎたら revision が同じでも作り直す', async () => {
    let t = 1_000;
    const { search, add, store } = setup({ now: () => t });
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    t += DEFAULT_CACHE_TTL_MS - 1;
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(list).toHaveBeenCalledTimes(1);
    t += 1;
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(list).toHaveBeenCalledTimes(2);
    expect(DEFAULT_CACHE_TTL_MS).toBe(10 * 60 * 1000);
  });

  it('cacheTtlMs で TTL を変えられる', async () => {
    let t = 0;
    const { search, add, store } = setup({ now: () => t, cacheTtlMs: 1_000 });
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    t += 1_000;
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('同時の作り直しは 1 回にまとめる', async () => {
    const { search, add, store, events } = setup();
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    const results = await Promise.all([
      search.search({ text: 'トイレ', areaId: 'a1', limit: 3 }),
      search.search({ text: 'トイレ', areaId: 'a1', limit: 3 }),
      search.search({ text: 'お手洗い', areaId: 'a1', limit: 3 }),
    ]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(events('info', 'knowledge_search.index_loaded')).toHaveLength(1);
    expect(results.map(ids)).toEqual([['d1'], ['d1'], ['d1']]);
  });

  it('スコープごとに別のキャッシュを持つ', async () => {
    const { search, add, store } = setup();
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await search.search({ text: 'トイレ', areaId: 'a2', limit: 3 });
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await search.search({ text: 'トイレ', areaId: 'a2', limit: 3 });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('areaId を省略した検索は ALL_SCOPE の revision で照合してキャッシュし、upsert の後は listAll を読み直す', async () => {
    const { search, add, store, events } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    expect(store.revisions()).toEqual({ a1: 1, [ALL_SCOPE]: 1 });
    const all = vi.spyOn(store, 'listAll');
    const list = vi.spyOn(store, 'listByAreas');
    const revisions = vi.spyOn(store, 'getRevisions');
    await search.search({ text: 'トイレ', limit: 3 });
    await search.search({ text: 'トイレ', limit: 3 });
    expect(all).toHaveBeenCalledTimes(1);
    expect(revisions).toHaveBeenCalledWith([ALL_SCOPE]);
    expect(events('info', 'knowledge_search.hybrid').map((p) => p.cache)).toEqual(['rebuilt', 'hit']);
    expect(events('info', 'knowledge_search.index_loaded').at(-1)).toMatchObject({
      scope: 'all',
      revisions: { [ALL_SCOPE]: 1 },
    });

    await add('d2', 'a2', '売店', '2 階');
    expect(ids(await search.search({ text: '売店', limit: 3 }))).toEqual(['d2']);
    expect(all).toHaveBeenCalledTimes(2);
    // 別のプロセスの加算（_all）でも作り直す
    await store.bumpRevision(ALL_SCOPE);
    await search.search({ text: '売店', limit: 3 });
    expect(all).toHaveBeenCalledTimes(3);
    expect(list).not.toHaveBeenCalled();
  });

  it('areaId に ALL_SCOPE を送っても、全件の索引を使い回さない', async () => {
    const { search, add } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    expect(ids(await search.search({ text: 'トイレ', limit: 3 }))).toEqual(['d1']);
    expect(await search.search({ text: 'トイレ', areaId: ALL_SCOPE, limit: 3 })).toEqual([]);
    expect(ids(await search.search({ text: 'トイレ', limit: 3 }))).toEqual(['d1']);
  });

  it('areaId 省略と areaId=ALL_SCOPE を交互に送っても、キャッシュを奪い合わない（listAll も listByAreas も 1 回）', async () => {
    const { search, add, store } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    const all = vi.spyOn(store, 'listAll');
    const list = vi.spyOn(store, 'listByAreas');
    for (let i = 0; i < 10; i++) {
      await search.search({ text: 'トイレ', limit: 3 });
      await search.search({ text: 'トイレ', areaId: ALL_SCOPE, limit: 3 });
    }
    expect(all).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith([ALL_SCOPE, GLOBAL_AREA_ID]);
  });

  it(`キャッシュは件数の上限（既定 ${MAX_CACHED_SCOPES}）つきの LRU。超えたら最も古いスコープを捨てて作り直す`, async () => {
    expect(MAX_CACHED_SCOPES).toBe(20);
    const { search, add, store } = setup({ embedding: null, maxCachedScopes: 2 });
    await add('d1', 'a1', 'トイレ', '1 階');
    const list = vi.spyOn(store, 'listByAreas');
    const scopesOfCall = () => list.mock.calls.map(([areas]) => areas[0]);
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    await search.search({ text: 'トイレ', areaId: 'a2', limit: 3 });
    // a1 を使い直すと、最も古いのは a2 になる
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(scopesOfCall()).toEqual(['a1', 'a2']);
    // a3 で上限を超え、a2 が捨てられる
    await search.search({ text: 'トイレ', areaId: 'a3', limit: 3 });
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(scopesOfCall()).toEqual(['a1', 'a2', 'a3']);
    await search.search({ text: 'トイレ', areaId: 'a2', limit: 3 });
    expect(scopesOfCall()).toEqual(['a1', 'a2', 'a3', 'a2']);
  });

  it('maxCachedScopes は正の整数でなければ throw する', () => {
    const base = { store: createMemoryKnowledgeIndexStore(), embedding: null, getBlobStore: () => createMemoryBlobStore() };
    expect(() => createHybridKnowledgeSearch({ ...base, maxCachedScopes: 0 })).toThrow(/maxCachedScopes/);
    expect(() => createHybridKnowledgeSearch({ ...base, maxCachedScopes: 1.5 })).toThrow(/maxCachedScopes/);
  });

  it('作り直しの途中で自分の upsert があり、revision の加算に失敗したら、その結果はキャッシュせず次で作り直す', async () => {
    const { search, add, store } = setup({ embedding: null });
    await add('d1', 'a1', 'トイレ', '1 階');
    const realList = store.listByAreas.bind(store);
    let entered!: () => void;
    const listEntered = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = vi.spyOn(store, 'listByAreas').mockImplementationOnce(async (areas) => {
      const records = await realList(areas); // upsert より前の内容
      entered();
      await gate;
      return records;
    });

    const first = search.search({ text: 'トイレ', areaId: 'a1', limit: 5 });
    await listEntered;
    const bump = vi.spyOn(store, 'bumpRevision').mockRejectedValue(new Error('bump failed'));
    await add('d2', 'a1', 'トイレ', '2 階');
    bump.mockRestore();
    expect(store.revisions()).toEqual({ a1: 1, [ALL_SCOPE]: 1 }); // 加算されていない
    release();
    expect(ids(await first)).toEqual(['d1']);

    // revision は同じだが、構築の途中で無効化されたので古い結果はキャッシュされていない
    expect(ids(await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 })).sort()).toEqual(['d1', 'd2']);
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe('createHybridKnowledgeSearch: ログ', () => {
  it('index_loaded に scope・revisions・docCount・totalChars・vectorMissing・vectorMismatch・loadMs を出す', async () => {
    const { search, add, events } = setup();
    await add('d1', 'a1', 'トイレ', '1 階');
    await add('g1', GLOBAL_AREA_ID, '売店', '2 階');
    await search.search({ text: 'トイレ', areaId: 'a1', limit: 3 });
    expect(events('info', 'knowledge_search.index_loaded')).toEqual([
      {
        event: 'knowledge_search.index_loaded',
        scope: 'a1+_global',
        revisions: { a1: 1, [GLOBAL_AREA_ID]: 1 },
        docCount: 2,
        totalChars: 'トイレ\n\n1 階\n'.length + '売店\n\n2 階\n'.length,
        vectorMissing: 0,
        vectorMismatch: 0,
        loadMs: expect.any(Number),
      },
    ]);
  });

  it('hybrid に上位 5 件の内訳・所要時間・質問の先頭 100 文字を出す', async () => {
    const { search, add, events } = setup();
    for (let i = 0; i < 7; i++) await add(`d${i}`, 'a1', `トイレ ${i}`, '1 階');
    const longQuery = `トイレ${'ー'.repeat(200)}`;
    await search.search({ text: longQuery, areaId: 'a1', limit: 3 });
    const log = events('info', 'knowledge_search.hybrid')[0];
    expect(log).toMatchObject({
      areaId: 'a1',
      mode: 'hybrid',
      cache: 'rebuilt',
      embedMs: expect.any(Number),
      totalMs: expect.any(Number),
      query: longQuery.slice(0, 100),
    });
    const top = log.top as Array<Record<string, unknown>>;
    expect(top).toHaveLength(5);
    expect(top[0]).toEqual({
      docId: expect.any(String),
      bm25Rank: expect.any(Number),
      vecRank: expect.any(Number),
      cosine: expect.any(Number),
      rrf: expect.any(Number),
    });
  });
});
