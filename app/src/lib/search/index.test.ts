import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryKnowledgeSearch } from './memory';

// google-auth-library は static import せず vi.hoisted の spy と vi.mock だけで扱う（ESLint の境界制限のため）。
const auth = vi.hoisted(() => ({ ctor: vi.fn() }));
vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    constructor(options: unknown) {
      auth.ctor(options);
    }
  },
}));

// vertex 用の最小限の設定（KNOWLEDGE_SEARCH=vertex を明示する。既定は hybrid）。
function stubVertexEnv(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    KNOWLEDGE_SEARCH: 'vertex',
    BLOB_STORE: undefined,
    VERTEX_SEARCH_PROJECT_ID: 'proj-1',
    VERTEX_SEARCH_LOCATION: 'global',
    VERTEX_SEARCH_DATASTORE_ID: 'ds-1',
    VERTEX_SEARCH_BUCKET: undefined,
    GCS_BUCKET: 'bucket-1',
    ...overrides,
  };
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

// hybrid 用の設定（KNOWLEDGE_SEARCH は未設定＝既定）。memory の DataStore / BlobStore と埋め込みなしで動く。
function stubHybridEnv(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    KNOWLEDGE_SEARCH: undefined,
    DATA_STORE: 'memory',
    BLOB_STORE: 'memory',
    EMBEDDING_PROVIDER: 'none',
    ...overrides,
  };
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

// モジュールの状態（差し替え・キャッシュ）をテストごとに切り離す
async function loadIndex() {
  vi.resetModules();
  return import('./index');
}

beforeEach(() => {
  auth.ctor.mockReset();
});

afterEach(async () => {
  vi.unstubAllEnvs(); // NODE_ENV=production のままだと差し替えを戻せない
  (await import('./index')).__setKnowledgeSearchForTest(null);
  // data・blob の memory の保存先は globalThis に置かれ、resetModules では消えない。次の試験へ持ち越さないよう捨てる。
  (await import('@/lib/data')).__setRepositoriesForTest(null);
  (await import('@/lib/blob')).__setBlobStoreForTest(null);
});

describe('getKnowledgeSearch', () => {
  it('モジュールを読み込むだけでは環境変数を読まない', async () => {
    stubVertexEnv({
      KNOWLEDGE_SEARCH: 'unknown-search',
      VERTEX_SEARCH_PROJECT_ID: '',
      GCS_BUCKET: '',
    });
    await expect(loadIndex()).resolves.toBeDefined();
    expect(auth.ctor).not.toHaveBeenCalled();
  });

  it('__setKnowledgeSearchForTest で差し替えた実装を返す', async () => {
    const { getKnowledgeSearch, __setKnowledgeSearchForTest } = await loadIndex();
    const fake = createMemoryKnowledgeSearch();
    __setKnowledgeSearchForTest(fake);
    expect(getKnowledgeSearch()).toBe(fake);
  });

  it('null で差し替えを解除すると本番実装を生成しようとする（環境変数が未設定なら throw）', async () => {
    stubVertexEnv({ VERTEX_SEARCH_PROJECT_ID: '' });
    const { getKnowledgeSearch, __setKnowledgeSearchForTest } = await loadIndex();
    __setKnowledgeSearchForTest(createMemoryKnowledgeSearch());
    __setKnowledgeSearchForTest(null);
    expect(() => getKnowledgeSearch()).toThrow('VERTEX_SEARCH_PROJECT_ID');
  });

  it('null を渡すと生成済みのキャッシュを捨て、次の取得で再生成される', async () => {
    stubVertexEnv({ KNOWLEDGE_SEARCH: 'memory', VERTEX_SEARCH_PROJECT_ID: '', GCS_BUCKET: '' });
    const { getKnowledgeSearch, __setKnowledgeSearchForTest } = await loadIndex();
    const first = getKnowledgeSearch();
    expect(getKnowledgeSearch()).toBe(first);
    __setKnowledgeSearchForTest(null);
    const second = getKnowledgeSearch();
    expect(second).not.toBe(first);
    expect(getKnowledgeSearch()).toBe(second);
  });

  it('モジュールを読み込んだ後に変えた接続変数が、取得時に使われる（読み込み直さない）', async () => {
    stubVertexEnv({ VERTEX_SEARCH_BUCKET: 'other-bucket' });
    const { getKnowledgeSearch } = await loadIndex();
    // 読み込み時の値（不一致）が使われるなら throw するはず。取得時の値（一致）が使われれば通る。
    vi.stubEnv('VERTEX_SEARCH_BUCKET', 'late-bucket');
    vi.stubEnv('GCS_BUCKET', 'late-bucket');
    expect(() => getKnowledgeSearch()).not.toThrow();
    expect(auth.ctor).toHaveBeenCalledTimes(1);
  });

  describe('vertex（KNOWLEDGE_SEARCH=vertex を明示）', () => {
    it('createDefaultVertexKnowledgeSearch で一度だけ生成してキャッシュする（生成時に外部へ接続しない）', async () => {
      stubVertexEnv();
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const { getKnowledgeSearch } = await loadIndex();
      const first = getKnowledgeSearch();
      expect(getKnowledgeSearch()).toBe(first);
      expect(typeof first.search).toBe('function');
      expect(auth.ctor).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('KNOWLEDGE_SEARCH は小文字化と trim をして解釈する', async () => {
      stubVertexEnv({ KNOWLEDGE_SEARCH: ' Vertex ' });
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).not.toThrow();
      expect(auth.ctor).toHaveBeenCalledTimes(1);
    });

    it('VERTEX_SEARCH_BUCKET が GCS_BUCKET と同じなら通る', async () => {
      stubVertexEnv({ VERTEX_SEARCH_BUCKET: 'bucket-1' });
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).not.toThrow();
    });

    it('VERTEX_SEARCH_BUCKET が GCS_BUCKET と異なれば throw し、キャッシュしない', async () => {
      stubVertexEnv({ VERTEX_SEARCH_BUCKET: 'other-bucket' });
      const { getKnowledgeSearch } = await loadIndex();
      const { logger } = await import('@/lib/logger'); // loadIndex() と同じモジュール登録簿から取る
      const warn = vi.spyOn(logger, 'warn').mockResolvedValue(undefined);
      expect(() => getKnowledgeSearch()).toThrow(
        'VERTEX_SEARCH_BUCKET と GCS_BUCKET が一致しません。Vertex AI Search は BlobStore と同じバケットを使います。',
      );
      // 例外文言（応答・運用画面まで届く）にはバケット名を含めず、値は warn ログにだけ出す。
      let message = '';
      try {
        getKnowledgeSearch();
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('一致しません');
      expect(message).not.toContain('other-bucket');
      expect(message).not.toContain('bucket-1');
      expect(warn).toHaveBeenCalledWith({
        event: 'search.bucket_mismatch',
        vertexSearchBucket: 'other-bucket',
        gcsBucket: 'bucket-1',
      });
      warn.mockRestore();
      expect(auth.ctor).not.toHaveBeenCalled();
      vi.stubEnv('VERTEX_SEARCH_BUCKET', undefined);
      expect(() => getKnowledgeSearch()).not.toThrow();
    });

    it('BLOB_STORE が gcs でなければ throw する', async () => {
      stubVertexEnv({ BLOB_STORE: 'memory' });
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).toThrow(
        'KNOWLEDGE_SEARCH=vertex は BLOB_STORE=gcs が必要です。開発でメモリ実装を使うなら KNOWLEDGE_SEARCH=memory を指定してください。',
      );
      expect(auth.ctor).not.toHaveBeenCalled();
    });

    it('NODE_ENV=production でも選べる', async () => {
      stubVertexEnv();
      vi.stubEnv('NODE_ENV', 'production');
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).not.toThrow();
    });
  });

  describe('hybrid（既定）', () => {
    const KEY = 'knowledge/a1/d1.txt';
    const BODY = 'トイレは入口の右手にあります';

    async function putBody() {
      const { getBlobStore } = await import('@/lib/blob'); // loadIndex() と同じモジュール登録簿から取る
      await getBlobStore().put(KEY, BODY, { contentType: 'text/plain; charset=utf-8' });
    }

    it('KNOWLEDGE_SEARCH 未設定で hybrid が選ばれ、一度だけ生成してキャッシュする（GoogleAuth は作られない）', async () => {
      stubHybridEnv();
      const { getKnowledgeSearch } = await loadIndex();
      const first = getKnowledgeSearch();
      expect(getKnowledgeSearch()).toBe(first);
      expect(typeof first.search).toBe('function');
      expect(auth.ctor).not.toHaveBeenCalled();
    });

    it('DATA_STORE=memory ＋ BLOB_STORE=memory ＋ EMBEDDING_PROVIDER=none で search / upsert / findIndexed が動く', async () => {
      stubHybridEnv();
      const { getKnowledgeSearch } = await loadIndex();
      await putBody();
      const search = getKnowledgeSearch();
      const source = { key: KEY };
      expect(Array.from(await search.findIndexed([source]))).toEqual([]);
      const result = await search.upsert({ docId: 'd1', areaId: 'a1', source });
      expect(result).toEqual({ status: 'indexed', embedding: 'none' });
      expect(Array.from(await search.findIndexed([source]))).toEqual([KEY]);
      const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 });
      expect(hits.map((h) => h.docId)).toEqual(['d1']);
      expect(hits[0]?.score).toBeUndefined(); // 埋め込みなしなので BM25 だけ
    });

    it('EMBEDDING_PROVIDER 未設定なら最初の呼び出しで throw し、キャッシュせず次の呼び出しで再試行される', async () => {
      stubHybridEnv({ EMBEDDING_PROVIDER: undefined });
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).toThrow('EMBEDDING_PROVIDER を指定してください');
      expect(() => getKnowledgeSearch()).toThrow('EMBEDDING_PROVIDER を指定してください');
      vi.stubEnv('EMBEDDING_PROVIDER', 'none');
      expect(() => getKnowledgeSearch()).not.toThrow();
    });

    it('__setEmbeddingClientForTest で差し替えた偽の埋め込みが使われる（EMBEDDING_PROVIDER 未設定でも throw しない）', async () => {
      stubHybridEnv({ EMBEDDING_PROVIDER: undefined });
      const { getKnowledgeSearch } = await loadIndex();
      // loadIndex() 以降は同じモジュール登録簿なので、index.ts が使う embedding と同じものを差し替えられる。
      const { __setEmbeddingClientForTest } = await import('@/lib/embedding');
      const { createFakeEmbeddingClient } = await import('@/lib/embedding/fake');
      const fake = createFakeEmbeddingClient();
      __setEmbeddingClientForTest(fake);
      try {
        await putBody();
        const search = getKnowledgeSearch();
        const result = await search.upsert({ docId: 'd1', areaId: 'a1', source: { key: KEY } });
        expect(result).toEqual({ status: 'indexed', embedding: 'created' });
        expect(fake.calls.length).toBeGreaterThan(0);
        const hits = await search.search({ text: 'トイレ', areaId: 'a1', limit: 5 });
        expect(hits.map((h) => h.docId)).toEqual(['d1']);
        expect(typeof hits[0]?.score).toBe('number');
      } finally {
        __setEmbeddingClientForTest(null);
      }
    });
  });

  describe('memory', () => {
    it('テスト（NODE_ENV=test）では返り、GoogleAuth は作られない。2 回目の呼び出しで同じインスタンスを返す', async () => {
      stubVertexEnv({ KNOWLEDGE_SEARCH: 'memory', VERTEX_SEARCH_PROJECT_ID: '', GCS_BUCKET: '' });
      const { getKnowledgeSearch } = await loadIndex();
      const first = getKnowledgeSearch();
      expect(getKnowledgeSearch()).toBe(first);
      expect(typeof first.search).toBe('function');
      expect(auth.ctor).not.toHaveBeenCalled();
    });

    it('upsert した文書が取り込み済みになる（indexOnUpsert: true）', async () => {
      stubVertexEnv({ KNOWLEDGE_SEARCH: 'memory', BLOB_STORE: 'memory' });
      const { getKnowledgeSearch } = await loadIndex();
      const search = getKnowledgeSearch();
      const source = { key: 'k1' };
      await search.upsert({ docId: 'd1', areaId: 'a1', source });
      expect(Array.from(await search.findIndexed([source]))).toEqual(['k1']);
    });

    it('NODE_ENV=production では throw し、キャッシュしない', async () => {
      stubVertexEnv({ KNOWLEDGE_SEARCH: 'memory' });
      vi.stubEnv('NODE_ENV', 'production');
      const { getKnowledgeSearch } = await loadIndex();
      expect(() => getKnowledgeSearch()).toThrow(/KNOWLEDGE_SEARCH=memory.*NODE_ENV=production.*hybrid を指定してください/);
      expect(() => getKnowledgeSearch()).toThrow(/NODE_ENV=production/);
      vi.stubEnv('NODE_ENV', 'test');
      expect(() => getKnowledgeSearch()).not.toThrow();
    });
  });

  it('未知の値は最初の呼び出しで throw し、失敗した生成はキャッシュしない', async () => {
    stubVertexEnv({ KNOWLEDGE_SEARCH: 'elastic' });
    const { getKnowledgeSearch } = await loadIndex();
    expect(() => getKnowledgeSearch()).toThrow(
      'KNOWLEDGE_SEARCH の値が不正です（"elastic"）。hybrid / vertex / memory のいずれかを指定してください。',
    );
    expect(() => getKnowledgeSearch()).toThrow('KNOWLEDGE_SEARCH の値が不正です');
    expect(auth.ctor).not.toHaveBeenCalled();
    vi.stubEnv('KNOWLEDGE_SEARCH', 'memory');
    expect(() => getKnowledgeSearch()).not.toThrow();
  });
});

describe('__setKnowledgeSearchForTest', () => {
  it('NODE_ENV=production では throw する', async () => {
    const { __setKnowledgeSearchForTest } = await loadIndex();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setKnowledgeSearchForTest(createMemoryKnowledgeSearch())).toThrow();
  });
});
