import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest, getText } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { __setKnowledgeSearchForTest, KnowledgeSearchError } from '@/lib/search';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';
import type { KnowledgeDoc } from '@/lib/types';
import { DELETE, GET, PATCH } from './route';

const GENERIC = '索引への登録に失敗しました。サーバーのログを確認してください';
const UPSERT_NEUTRAL = 'ナレッジの索引への登録に失敗しました';
const REMOVE_NEUTRAL = 'ナレッジの索引からの削除に失敗しました';
/** 検索サービスの応答本文に相当する詳細（利用者に返してはいけない）。 */
const INTERNAL = 'Discovery Engine 失敗 (HTTP 500): projects/secret-project/locations/global';

const TEXT_KEY = 'knowledge/a1/k1.txt';

const doc = (extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id: 'k1',
  title: '旧タイトル',
  gcsPath: TEXT_KEY,
  areaId: 'a1',
  syncStatus: 'synced',
  syncedAt: 100,
  createdAt: 1,
  ...extra,
});

function setup(knowledgeDoc: KnowledgeDoc = doc()) {
  const repos = createMemoryRepositories({ knowledgeDocs: [knowledgeDoc] });
  const blobs = createMemoryBlobStore({
    [knowledgeDoc.gcsPath]: { body: `${knowledgeDoc.title}\n\n旧本文\n`, contentType: 'text/plain; charset=utf-8' },
  });
  const search = createMemoryKnowledgeSearch([
    { docId: knowledgeDoc.id, areaId: knowledgeDoc.areaId, sourceKey: knowledgeDoc.gcsPath, indexed: true },
  ]);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  __setKnowledgeSearchForTest(search);
  return { repos, blobs, search };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function get(id = 'k1') {
  return GET(new NextRequest(`http://localhost/api/knowledge/${id}`), params(id));
}

function patch(body: unknown, id = 'k1') {
  return PATCH(
    new NextRequest(`http://localhost/api/knowledge/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
    params(id),
  );
}

function del(id = 'k1') {
  return DELETE(new NextRequest(`http://localhost/api/knowledge/${id}`, { method: 'DELETE' }), params(id));
}

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
  __setKnowledgeSearchForTest(null);
});

describe('GET /api/knowledge/[id]', () => {
  it('メタ情報とタイトルを除いた本文を返す', async () => {
    setup();
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, doc: { id: 'k1' }, content: '旧本文' });
  });

  it('存在しなければ 404', async () => {
    setup();
    expect((await get('nope')).status).toBe(404);
  });
});

describe('PATCH /api/knowledge/[id]', () => {
  it('本文を同じキーに上書きし、同じ docId で upsert し、pending にリセットする', async () => {
    const { repos, blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');

    const res = await patch({ title: ' 新タイトル ', content: ' 新本文 ' });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ success: true, content: '新本文' });
    expect(json.doc).toMatchObject({ id: 'k1', title: '新タイトル', syncStatus: 'pending' });
    expect(json.doc.syncedAt).toBeUndefined();
    expect(json.doc.syncError).toBeUndefined();

    expect(await getText(blobs, TEXT_KEY)).toBe('新タイトル\n\n新本文\n');
    // route は本文だけを書く（取り込み用の metadata は検索の実装側の責務）
    expect(blobs.keys()).toEqual([TEXT_KEY]);
    expect(upsert).toHaveBeenCalledWith({ docId: 'k1', areaId: 'a1', source: { key: TEXT_KEY } });
    expect(search.dump()).toEqual([{ docId: 'k1', areaId: 'a1', sourceKey: TEXT_KEY, indexed: false }]);

    const stored = await repos.knowledgeDocs.get('k1');
    expect(stored).toMatchObject({ title: '新タイトル', syncStatus: 'pending' });
    expect(stored?.syncedAt).toBeUndefined();
  });

  it('upsert の失敗（failNext）→ syncStatus: failed と syncError。本文の上書きは残る', async () => {
    const { repos, blobs, search } = setup();
    search.failNext('upsert');

    const res = await patch({ title: '新タイトル', content: '新本文' });

    expect(res.status).toBe(200);
    const json = await res.json();
    // 偽実装の既定の文言がそのまま syncError になる（実装の中立な文言はアダプタのテストで固定する）
    const syncError = 'memory knowledge search: upsert failed';
    expect(json.doc).toMatchObject({ title: '新タイトル', syncStatus: 'failed', syncError });
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ syncStatus: 'failed', syncError });
    expect(await getText(blobs, TEXT_KEY)).toBe('新タイトル\n\n新本文\n');
  });

  it('syncError は KnowledgeSearchError の中立な文言だけで、応答本文（cause）を含まない', async () => {
    const { repos, search } = setup();
    vi.spyOn(search, 'upsert').mockRejectedValueOnce(
      new KnowledgeSearchError('upsert', UPSERT_NEUTRAL, { cause: new Error(INTERNAL) }),
    );

    const res = await patch({ title: 't', content: 'c' });

    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text).doc.syncError).toBe(UPSERT_NEUTRAL);
    expect((await repos.knowledgeDocs.get('k1'))?.syncError).toBe(UPSERT_NEUTRAL);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.index_failed', error: expect.objectContaining({ cause: expect.objectContaining({ message: INTERNAL }) }) }),
    ]);
  });

  it('upsert が indexed を返すと synced と syncedAt で保存する', async () => {
    const { repos, blobs } = setup(doc({ syncStatus: 'failed', syncError: '前回の失敗' }));
    __setKnowledgeSearchForTest(
      createMemoryKnowledgeSearch(
        [{ docId: 'k1', areaId: 'a1', sourceKey: TEXT_KEY, indexed: true }],
        { indexOnUpsert: true, getBlobStore: () => blobs },
      ),
    );
    const before = Date.now();

    const res = await patch({ title: '新タイトル', content: '新本文' });

    const json = await res.json();
    expect(json.doc).toMatchObject({ syncStatus: 'synced' });
    expect(json.doc.syncedAt).toBeGreaterThanOrEqual(before);
    expect(json.doc.syncError).toBeUndefined();
    const stored = await repos.knowledgeDocs.get('k1');
    expect(stored).toMatchObject({ syncStatus: 'synced', syncedAt: json.doc.syncedAt });
    expect(stored?.syncError).toBeUndefined();
  });

  it('KnowledgeSearchError 以外の例外では固定文言を記録し、詳細は応答に含めない', async () => {
    const { repos, search } = setup();
    vi.spyOn(search, 'upsert').mockRejectedValueOnce(new Error(INTERNAL));

    const res = await patch({ title: 't', content: 'c' });

    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text).doc).toMatchObject({ syncStatus: 'failed', syncError: GENERIC });
    expect((await repos.knowledgeDocs.get('k1'))?.syncError).toBe(GENERIC);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.index_failed', operation: 'update', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });

  it('成功時は前回の syncError を消す', async () => {
    const { repos } = setup(doc({ syncStatus: 'failed', syncError: '前回の失敗' }));
    await patch({ content: '新本文' });
    const stored = await repos.knowledgeDocs.get('k1');
    expect(stored).toMatchObject({ title: '旧タイトル', syncStatus: 'pending' });
    expect(stored?.syncError).toBeUndefined();
  });

  it('本文が 50,000 文字を超えると 400 で、本文と索引は変えない', async () => {
    const { blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');

    const res = await patch({ title: 't', content: 'あ'.repeat(50_001) });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('本文は 50,000 文字以内にしてください');
    expect(await getText(blobs, TEXT_KEY)).toBe('旧タイトル\n\n旧本文\n');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('タイトルが 200 文字を超えると 400 で、本文と索引は変えない', async () => {
    const { blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');

    const res = await patch({ title: 'あ'.repeat(201), content: 'c' });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('タイトルは 200 文字以内にしてください');
    expect(await getText(blobs, TEXT_KEY)).toBe('旧タイトル\n\n旧本文\n');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('content が無ければ 400、存在しなければ 404', async () => {
    setup();
    expect((await patch({ title: 't' })).status).toBe(400);
    expect((await patch({ title: 't', content: 'c' }, 'nope')).status).toBe(404);
  });
});

describe('DELETE /api/knowledge/[id]', () => {
  it('索引 → 本文 → レコードの順で消す', async () => {
    const { repos, blobs, search } = setup();
    const order: string[] = [];
    const remove = vi.spyOn(search, 'removeBySource');
    remove.mockImplementation(async (source) => {
      order.push(`index:${source.key}`);
      return 1;
    });
    const blobDelete = blobs.delete.bind(blobs);
    vi.spyOn(blobs, 'delete').mockImplementation(async (key) => {
      order.push(`blob:${key}`);
      await blobDelete(key);
    });
    const recordDelete = repos.knowledgeDocs.delete.bind(repos.knowledgeDocs);
    vi.spyOn(repos.knowledgeDocs, 'delete').mockImplementation(async (id) => {
      order.push(`record:${id}`);
      await recordDelete(id);
    });

    const res = await del();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(order).toEqual([`index:${TEXT_KEY}`, `blob:${TEXT_KEY}`, 'record:k1']);
    expect(remove).toHaveBeenCalledWith({ key: TEXT_KEY });
    expect(blobs.keys()).toEqual([]);
    expect(await repos.knowledgeDocs.get('k1')).toBeNull();
  });

  it('索引から実際に消える（メモリ版検索の状態）', async () => {
    const { search } = setup();
    await del();
    expect(search.dump()).toEqual([]);
  });

  it('索引の削除に失敗（failNext）→ 500 で、本文・レコード・索引は残す', async () => {
    const { repos, blobs, search } = setup();
    search.failNext('remove');

    const res = await del();

    expect(res.status).toBe(500);
    // 偽実装の既定の文言がそのまま返る
    expect(await res.json()).toEqual({ success: false, error: 'memory knowledge search: remove failed' });
    expect(await getText(blobs, TEXT_KEY)).toBe('旧タイトル\n\n旧本文\n');
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ id: 'k1' });
    expect(search.dump()).toHaveLength(1);
  });

  it('500 の応答は KnowledgeSearchError の中立な文言だけで、応答本文（cause）を含まない', async () => {
    const { search } = setup();
    vi.spyOn(search, 'removeBySource').mockRejectedValueOnce(
      new KnowledgeSearchError('remove', REMOVE_NEUTRAL, { cause: new Error(INTERNAL) }),
    );

    const res = await del();

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: REMOVE_NEUTRAL });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.delete_failed', error: expect.objectContaining({ message: REMOVE_NEUTRAL, cause: expect.objectContaining({ message: INTERNAL }) }) }),
    ]);
  });

  it('本文の削除に失敗してもレコードは消す', async () => {
    const { repos, blobs } = setup();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('blob down'));

    const res = await del();

    expect(res.status).toBe(200);
    expect(await repos.knowledgeDocs.get('k1')).toBeNull();
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'knowledge.body_delete_failed', error: 'blob down' }),
    ]);
  });

  it('本文の削除の失敗が Error でなくても、内容を残す', async () => {
    const { blobs } = setup();
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce('raw failure');
    expect((await del()).status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'knowledge.body_delete_failed', error: 'raw failure' }),
    ]);
  });

  it('存在しなければ 404 で、索引には触れない', async () => {
    const { search } = setup();
    const remove = vi.spyOn(search, 'removeBySource');
    expect((await del('nope')).status).toBe(404);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('/api/knowledge/[id] の入力の検査と 500 の文言', () => {
  it('PATCH: 本文が JSON でなければ 400（500 にしない）', async () => {
    setup();
    const res = await PATCH(
      new NextRequest('http://localhost/api/knowledge/k1', {
        method: 'PATCH',
        body: 'content=x',
        headers: { 'content-type': 'application/json' },
      }),
      params('k1'),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
  });

  it.each([
    ['title が数値', { title: 1, content: 'c' }, 'title は文字列で指定してください'],
    ['content が null', { content: null }, 'content は文字列で指定してください'],
  ])('PATCH: %s は 400 で、本文を書き換えない', async (_label, body, error) => {
    const { blobs } = setup();
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error });
    expect(await getText(blobs, TEXT_KEY)).toBe('旧タイトル\n\n旧本文\n');
  });

  it.each(['k1/x', '..', 'x'.repeat(65)])('ID の形でない id（%j）は、読まずに 404', async (id) => {
    const { repos } = setup();
    const read = vi.spyOn(repos.knowledgeDocs, 'get');
    expect((await get(id)).status).toBe(404);
    expect((await patch({ content: 'c' }, id)).status).toBe(404);
    expect((await del(id)).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it('GET: 本文が無ければ 500 で「knowledge body not found」（ストアの文言は出さない）', async () => {
    const { blobs } = setup();
    await blobs.delete(TEXT_KEY);
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'knowledge body not found' });
  });

  it('GET: 保存先の失敗は 500 で固定の文言（例外の文言は出さず、ログにだけ出す）', async () => {
    const { repos } = setup();
    const internal = new Error(INTERNAL);
    vi.spyOn(repos.knowledgeDocs, 'get').mockRejectedValueOnce(internal);
    const res = await get();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to load knowledge' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.read_failed', error: expect.objectContaining({ message: internal.message }) }),
    ]);
  });

  it('PATCH: 本文の保存の失敗は 500 で固定の文言', async () => {
    const { blobs } = setup();
    vi.spyOn(blobs, 'put').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await patch({ content: '新本文' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to update knowledge' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.update_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });

  it('DELETE: 記録の削除の失敗（検索以外の例外）は 500 で固定の文言', async () => {
    const { repos } = setup();
    vi.spyOn(repos.knowledgeDocs, 'delete').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await del();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to delete knowledge' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.delete_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});
