import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import type { BlobStore } from '@/lib/blob/types';
import { KnowledgeSearchError } from './types';
import { createDefaultVertexKnowledgeSearch, createVertexKnowledgeSearch } from './vertexKnowledgeSearch';
import type { FetchLike } from './vertexKnowledgeSearch';

const authMock = vi.hoisted(() => ({
  ctor: vi.fn(),
  getClient: vi.fn(),
  getAccessToken: vi.fn(),
}));

vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    constructor(options: unknown) {
      authMock.ctor(options);
    }
    getClient() {
      return authMock.getClient();
    }
  },
}));

const BASE =
  'https://discoveryengine.googleapis.com/v1/projects/proj-1/locations/global/collections/default_collection/dataStores/ds-1';
const BRANCH = `${BASE}/branches/0`;
const DOC_PREFIX = 'projects/proj-1/locations/global/collections/default_collection/dataStores/ds-1/branches/0/documents';
const SECRET_BODY = '{"error":{"message":"projects/proj-1 internal detail"}}';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = { url: string; init: RequestInit | undefined };

function setup(responder: (url: string, init?: RequestInit) => Response, store: BlobStore = createMemoryBlobStore()) {
  const calls: Call[] = [];
  const fetchMock = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url, init });
    return responder(url, init);
  });
  const getAccessToken = vi.fn(async () => 'tok-1');
  const search = createVertexKnowledgeSearch({
    projectId: 'proj-1',
    location: 'global',
    dataStoreId: 'ds-1',
    bucketName: 'bucket-1',
    getBlobStore: () => store,
    getAccessToken,
    fetch: fetchMock,
  });
  return { search, calls, fetchMock, getAccessToken, store };
}

function bodyOf(call: Call): unknown {
  return JSON.parse(String(call.init?.body));
}

let logs: Array<Record<string, unknown>>;

beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    logs.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
});

describe('createVertexKnowledgeSearch: search', () => {
  it('servingConfig の :search に POST し、ヘッダと本文（filter 付き）を送る', async () => {
    const { search, calls } = setup(() => json({ results: [] }));
    await search.search({ text: 'トイレ', areaId: 'area_1', limit: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/servingConfigs/default_search:search`);
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({
      Authorization: 'Bearer tok-1',
      'X-Goog-User-Project': 'proj-1',
      'Content-Type': 'application/json',
    });
    expect(bodyOf(calls[0])).toEqual({
      query: 'トイレ',
      pageSize: 3,
      relevanceScoreSpec: { returnRelevanceScore: true },
      filter: 'areaId: ANY("area_1","_global")',
    });
  });

  it('areaId がなければ filter を付けない', async () => {
    const { search, calls } = setup(() => json({}));
    await search.search({ text: 'q', limit: 5 });
    expect(bodyOf(calls[0])).toEqual({
      query: 'q',
      pageSize: 5,
      relevanceScoreSpec: { returnRelevanceScore: true },
    });
  });

  it('id とスコアを取り出し、id の無い結果は捨て、uri は返さない', async () => {
    const { search } = setup(() =>
      json({
        results: [
          { document: { id: 'd1', content: { uri: 'gs://bucket-1/knowledge/a/d1.txt' } }, modelScores: { relevance_score: { values: [0.7] } } },
          { document: { id: 'd2' } },
          { document: {} },
          {},
        ],
      }),
    );
    expect(await search.search({ text: 'q', limit: 3 })).toEqual([{ docId: 'd1', score: 0.7 }, { docId: 'd2' }]);
  });

  it('HTTP エラーは KnowledgeSearchError（中立な文言）になり、応答本文は cause と warn ログにだけ出る', async () => {
    const { search } = setup(() => new Response(SECRET_BODY, { status: 403 }));
    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    const kse = err as KnowledgeSearchError;
    expect(kse.operation).toBe('search');
    expect(kse.message).not.toContain('proj-1');
    expect(kse.message).not.toContain('403');
    expect(String(kse.cause)).toContain(SECRET_BODY);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ severity: 'WARNING', event: 'knowledge_search.failed', operation: 'search' });
    expect(String(logs[0].error)).toContain(SECRET_BODY);
  });

  it('トークン取得や fetch の例外も KnowledgeSearchError に包む', async () => {
    const { search, getAccessToken } = setup(() => json({}));
    getAccessToken.mockRejectedValueOnce(new Error('metadata server unreachable'));
    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as Error).message).not.toContain('metadata server');
  });
});

describe('createVertexKnowledgeSearch: upsert', () => {
  it('戻り値は { status: "accepted" }（反映は非同期）', async () => {
    const { search } = setup(() => json({ name: 'operations/op-1' }));
    const result = await search.upsert({ docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/d1.txt' } });
    expect(result).toEqual({ status: 'accepted' });
  });

  it('metadata JSONL を metadataPathOf(key) に保存し、documents:import を INCREMENTAL で呼ぶ', async () => {
    const { search, calls, store } = setup(() => json({ name: 'operations/op-1' }));
    await search.upsert({ docId: 'know_1', areaId: 'area_1', source: { key: 'knowledge/area_1/know_1.txt' } });

    const saved = await store.getBytes('knowledge-meta/area_1/know_1.jsonl');
    expect(saved).not.toBeNull();
    const text = Buffer.from(saved!).toString('utf-8');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(JSON.parse(text)).toEqual({
      id: 'know_1',
      structData: { areaId: 'area_1' },
      content: { mimeType: 'text/plain', uri: 'gs://bucket-1/knowledge/area_1/know_1.txt' },
    });
    expect((await store.head('knowledge-meta/area_1/know_1.jsonl'))?.contentType).toBe('application/jsonl');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BRANCH}/documents:import`);
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({
      Authorization: 'Bearer tok-1',
      'X-Goog-User-Project': 'proj-1',
      'Content-Type': 'application/json',
    });
    expect(bodyOf(calls[0])).toEqual({
      gcsSource: { inputUris: ['gs://bucket-1/knowledge-meta/area_1/know_1.jsonl'], dataSchema: 'document' },
      reconciliationMode: 'INCREMENTAL',
    });
  });

  it('旧形式のキー knowledge/{docId}.txt も metadata の規則どおりに保存する', async () => {
    const { search, store } = setup(() => json({ name: 'op' }));
    await search.upsert({ docId: 'd1', areaId: '_global', source: { key: 'knowledge/d1.txt' } });
    expect(await store.exists('knowledge-meta/d1.jsonl')).toBe(true);
  });

  it('import の HTTP エラーは KnowledgeSearchError（応答本文を含まない）', async () => {
    const { search } = setup(() => new Response(SECRET_BODY, { status: 500 }));
    const err = await search
      .upsert({ docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/d1.txt' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as KnowledgeSearchError).operation).toBe('upsert');
    expect((err as Error).message).not.toContain('internal detail');
    expect(String((err as KnowledgeSearchError).cause)).toContain('internal detail');
  });

  it('応答の error フィールドも KnowledgeSearchError にする', async () => {
    const { search } = setup(() => json({ name: 'op', error: { message: 'bad input projects/proj-1' } }));
    const err = await search
      .upsert({ docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/d1.txt' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as Error).message).not.toContain('proj-1');
  });

  it('metadata の保存に失敗したら import を呼ばず KnowledgeSearchError', async () => {
    const store = createMemoryBlobStore();
    vi.spyOn(store, 'put').mockRejectedValueOnce(new Error('bucket-1 forbidden'));
    const { search, fetchMock } = setup(() => json({ name: 'op' }), store);
    const err = await search
      .upsert({ docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/d1.txt' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as Error).message).not.toContain('bucket-1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['.txt だけ当たる（配信対象の areas/）', 'areas/a1/x.txt'],
    ['knowledge/ だけ当たる', 'knowledge/a1/x.md'],
  ])('規則 /^knowledge\\/.+\\.txt$/ の片側だけに当たるキーも拒否する（%s）', async (_label, key) => {
    const store = createMemoryBlobStore();
    const put = vi.spyOn(store, 'put');
    const { search, fetchMock } = setup(() => json({ name: 'op' }), store);
    const err = await search.upsert({ docId: 'd1', areaId: 'a1', source: { key } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as KnowledgeSearchError).operation).toBe('upsert');
    expect(put).not.toHaveBeenCalled();
    expect(store.keys()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('metadata のキーを導けないキー（本文を上書きしうる）は拒否する', async () => {
    const store = createMemoryBlobStore({ 'other/d1.md': { body: 'body', contentType: 'text/plain' } });
    const { search, fetchMock } = setup(() => json({ name: 'op' }), store);
    await expect(
      search.upsert({ docId: 'd1', areaId: 'a1', source: { key: 'other/d1.md' } }),
    ).rejects.toBeInstanceOf(KnowledgeSearchError);
    expect(Buffer.from((await store.getBytes('other/d1.md'))!).toString()).toBe('body');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('createVertexKnowledgeSearch: removeBySource', () => {
  const key = 'knowledge/a1/d1.txt';
  const uri = 'gs://bucket-1/knowledge/a1/d1.txt';
  const listBody = {
    documents: [
      { name: `${DOC_PREFIX}/d1`, id: 'd1', content: { uri } },
      { name: `${DOC_PREFIX}/legacy-xyz`, id: 'legacy-xyz', content: { uri } },
      { name: `${DOC_PREFIX}/d2`, id: 'd2', content: { uri: 'gs://bucket-1/knowledge/a1/d2.txt' } },
      { name: `${DOC_PREFIX}/d3`, id: 'd3' },
    ],
  };

  it('一覧（pageSize=1000）から URI で逆引きし、該当を全件 DELETE して件数を返す。metadata も消す', async () => {
    const store = createMemoryBlobStore({
      'knowledge-meta/a1/d1.jsonl': { body: '{}', contentType: 'application/jsonl' },
      'knowledge/a1/d1.txt': { body: 'body', contentType: 'text/plain' },
    });
    const { search, calls } = setup((_url, init) => (init?.method === 'DELETE' ? json({}) : json(listBody)), store);

    expect(await search.removeBySource({ key })).toBe(2);
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url])).toEqual([
      ['GET', `${BRANCH}/documents?pageSize=1000`],
      ['DELETE', `https://discoveryengine.googleapis.com/v1/${DOC_PREFIX}/d1`],
      ['DELETE', `https://discoveryengine.googleapis.com/v1/${DOC_PREFIX}/legacy-xyz`],
    ]);
    for (const c of calls) {
      expect(c.init?.headers).toEqual({ Authorization: 'Bearer tok-1', 'X-Goog-User-Project': 'proj-1' });
    }
    expect(await store.exists('knowledge-meta/a1/d1.jsonl')).toBe(false);
    // 本文は消さない（呼び出し側の責務）
    expect(await store.exists('knowledge/a1/d1.txt')).toBe(true);
  });

  it('該当が無ければ 0 を返す（成功）', async () => {
    const { search, calls } = setup(() => json({}));
    expect(await search.removeBySource({ key })).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('DELETE の HTTP エラーは KnowledgeSearchError で、metadata は消さない', async () => {
    const store = createMemoryBlobStore({
      'knowledge-meta/a1/d1.jsonl': { body: '{}', contentType: 'application/jsonl' },
    });
    const { search } = setup(
      (_url, init) => (init?.method === 'DELETE' ? new Response(SECRET_BODY, { status: 500 }) : json(listBody)),
      store,
    );
    const err = await search.removeBySource({ key }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as KnowledgeSearchError).operation).toBe('remove');
    expect((err as Error).message).not.toContain('internal detail');
    expect(await store.exists('knowledge-meta/a1/d1.jsonl')).toBe(true);
  });

  it('一覧の HTTP エラーも KnowledgeSearchError', async () => {
    const { search } = setup(() => new Response(SECRET_BODY, { status: 503 }));
    await expect(search.removeBySource({ key })).rejects.toBeInstanceOf(KnowledgeSearchError);
  });

  it('metadata の削除に失敗しても warn を出すだけで件数を返す', async () => {
    const store = createMemoryBlobStore();
    vi.spyOn(store, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    const { search } = setup((_url, init) => (init?.method === 'DELETE' ? json({}) : json(listBody)), store);
    expect(await search.removeBySource({ key })).toBe(2);
    expect(store.delete).toHaveBeenCalledWith('knowledge-meta/a1/d1.jsonl');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      severity: 'WARNING',
      event: 'knowledge_search.metadata_delete_failed',
      key: 'knowledge-meta/a1/d1.jsonl',
    });
  });

  it.each(['other/d1.md', 'areas/a1/x.txt', 'knowledge/a1/x.md'])(
    'metadata のキーを導けないキー（%s）では BlobStore の削除を呼ばない',
    async (badKey) => {
      const store = createMemoryBlobStore();
      const del = vi.spyOn(store, 'delete');
      const { search } = setup(() => json({}), store);
      expect(await search.removeBySource({ key: badKey })).toBe(0);
      expect(del).not.toHaveBeenCalled();
    },
  );
});

describe('createVertexKnowledgeSearch: findIndexed', () => {
  it('一覧を 1 回取得し、URI が一致して indexTime か indexStatus.indexTime があるものの key を返す', async () => {
    const { search, calls } = setup(() =>
      json({
        documents: [
          { name: 'n1', content: { uri: 'gs://bucket-1/knowledge/a/1.txt' }, indexTime: '2026-01-01T00:00:00Z' },
          { name: 'n2', content: { uri: 'gs://bucket-1/knowledge/a/2.txt' }, indexStatus: { indexTime: '2026-01-01T00:00:00Z' } },
          { name: 'n3', content: { uri: 'gs://bucket-1/knowledge/a/3.txt' } },
          { name: 'n4', content: { uri: 'gs://bucket-1/knowledge/a/4.txt' }, indexStatus: {} },
          { name: 'n5', content: { uri: 'gs://other-bucket/knowledge/a/5.txt' }, indexTime: '2026-01-01T00:00:00Z' },
          { name: 'n6', content: { uri: 'gs://bucket-1/knowledge/a/6.txt' }, indexTime: '2026-01-01T00:00:00Z' },
        ],
      }),
    );
    const found = await search.findIndexed([
      { key: 'knowledge/a/1.txt' },
      { key: 'knowledge/a/2.txt' },
      { key: 'knowledge/a/3.txt' },
      { key: 'knowledge/a/4.txt' },
      { key: 'knowledge/a/5.txt' },
    ]);
    expect([...found].sort()).toEqual(['knowledge/a/1.txt', 'knowledge/a/2.txt']);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BRANCH}/documents?pageSize=1000`);
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer tok-1', 'X-Goog-User-Project': 'proj-1' });
  });

  it('空の配列なら API を呼ばずに空集合を返す', async () => {
    const { search, fetchMock, getAccessToken } = setup(() => json({}));
    expect((await search.findIndexed([])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  it('HTTP エラーは KnowledgeSearchError（応答本文を含まない）', async () => {
    const { search } = setup(() => new Response(SECRET_BODY, { status: 500 }));
    const err = await search.findIndexed([{ key: 'knowledge/a/1.txt' }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as KnowledgeSearchError).operation).toBe('findIndexed');
    expect((err as Error).message).not.toContain('internal detail');
  });
});

describe('createDefaultVertexKnowledgeSearch', () => {
  beforeEach(() => {
    authMock.ctor.mockReset();
    authMock.getClient.mockReset();
    authMock.getAccessToken.mockReset();
    authMock.getAccessToken.mockResolvedValue({ token: 'tok-default' });
    authMock.getClient.mockResolvedValue({ getAccessToken: authMock.getAccessToken });
  });

  function create() {
    return createDefaultVertexKnowledgeSearch({
      projectId: 'proj-1',
      location: 'global',
      dataStoreId: 'ds-1',
      bucketName: 'bucket-1',
      getBlobStore: () => createMemoryBlobStore(),
    });
  }

  it('生成時に GoogleAuth を cloud-platform スコープで 1 回だけ作り、search() まで getClient を呼ばない', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ results: [] }));
    const search = create();
    expect(authMock.ctor).toHaveBeenCalledTimes(1);
    expect(authMock.ctor).toHaveBeenCalledWith({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });
    expect(authMock.getClient).not.toHaveBeenCalled();
    expect(authMock.getAccessToken).not.toHaveBeenCalled();

    await search.search({ text: 'トイレ', limit: 3 });
    await search.search({ text: 'トイレ', limit: 3 });
    expect(authMock.ctor).toHaveBeenCalledTimes(1);
    expect(authMock.getClient).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('search() で取得したトークンが Authorization ヘッダーに載る', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ results: [] }));
    await create().search({ text: 'トイレ', limit: 3 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/servingConfigs/default_search:search`);
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer tok-default' });
  });

  it('トークンが空なら KnowledgeSearchError（fetch は呼ばない）', async () => {
    authMock.getAccessToken.mockResolvedValue({ token: null });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ results: [] }));
    await expect(create().search({ text: 'トイレ', limit: 3 })).rejects.toBeInstanceOf(KnowledgeSearchError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
