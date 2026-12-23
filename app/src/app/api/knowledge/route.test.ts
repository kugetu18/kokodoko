import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest, getText } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { __setKnowledgeSearchForTest, KnowledgeSearchError } from '@/lib/search';
import { createMemoryKnowledgeSearch, type MemoryKnowledgeSeed } from '@/lib/search/memory';
import type { KnowledgeDoc } from '@/lib/types';
import { GET, POST } from './route';

const GENERIC = '索引への登録に失敗しました。サーバーのログを確認してください';
const NEUTRAL = 'ナレッジの索引への登録に失敗しました';
/** 検索サービスの応答本文に相当する詳細（利用者に返してはいけない）。 */
const INTERNAL = 'Discovery Engine documents:import 失敗 (HTTP 403): projects/secret-project/locations/global';

const doc = (id: string, extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id,
  title: `タイトル ${id}`,
  gcsPath: `knowledge/a1/${id}.txt`,
  areaId: 'a1',
  syncStatus: 'pending',
  createdAt: 1,
  ...extra,
});

function setup(knowledgeDocs: KnowledgeDoc[] = [], searchSeed: MemoryKnowledgeSeed[] = []) {
  // 登録先のエリア a1 を持たせる（実在しないエリアへの登録は 400 になるため）
  const repos = createMemoryRepositories({ knowledgeDocs, areas: [{ id: 'a1', name: 'エリア', createdAt: 1 }] });
  const blobs = createMemoryBlobStore();
  const search = createMemoryKnowledgeSearch(searchSeed);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  __setKnowledgeSearchForTest(search);
  return { repos, blobs, search };
}

function post(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/knowledge', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function get(query = '') {
  return GET(new NextRequest(`http://localhost/api/knowledge${query}`));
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

describe('POST /api/knowledge', () => {
  it('本文を BlobStore に保存し、索引に upsert して pending で保存する', async () => {
    const { repos, blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');

    const res = await post({ title: ' 営業時間 ', content: ' 9時から17時 ', areaId: 'a1' });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    const saved: KnowledgeDoc = json.doc;
    expect(saved.id).toMatch(/^know_/);
    expect(saved).toMatchObject({
      title: '営業時間',
      areaId: 'a1',
      gcsPath: `knowledge/a1/${saved.id}.txt`,
      syncStatus: 'pending',
    });
    expect(saved.syncError).toBeUndefined();

    expect(await getText(blobs, saved.gcsPath)).toBe('営業時間\n\n9時から17時\n');
    // route は本文だけを書く（取り込み用の metadata は検索の実装側の責務）
    expect(blobs.keys()).toEqual([saved.gcsPath]);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith({ docId: saved.id, areaId: 'a1', source: { key: saved.gcsPath } });
    expect(search.dump()).toEqual([
      { docId: saved.id, areaId: 'a1', sourceKey: saved.gcsPath, indexed: false },
    ]);

    expect(await repos.knowledgeDocs.get(saved.id)).toEqual(saved);
  });

  it('本文が 50,000 文字を超えると 400 で、何も保存しない', async () => {
    const { repos, blobs, search } = setup();

    const ok = await post({ title: 't', content: 'あ'.repeat(50_000), areaId: 'a1' });
    expect(ok.status).toBe(200);

    const res = await post({ title: 't', content: 'あ'.repeat(50_001), areaId: 'a1' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('本文は 50,000 文字以内にしてください');
    // 上限内の 1 件だけが残る
    expect(blobs.keys()).toHaveLength(1);
    expect(search.dump()).toHaveLength(1);
    expect(await repos.knowledgeDocs.list()).toHaveLength(1);
  });

  it('タイトルが 200 文字を超えると 400 で、何も保存しない', async () => {
    const { repos, blobs, search } = setup();

    const ok = await post({ title: 'あ'.repeat(200), content: 'c', areaId: 'a1' });
    expect(ok.status).toBe(200);

    const res = await post({ title: 'あ'.repeat(201), content: 'c', areaId: 'a1' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('タイトルは 200 文字以内にしてください');
    expect(blobs.keys()).toHaveLength(1);
    expect(search.dump()).toHaveLength(1);
    expect(await repos.knowledgeDocs.list()).toHaveLength(1);
  });

  it('upsert の失敗（failNext）→ syncStatus: failed と syncError を記録し、本文とレコードは残す', async () => {
    const { repos, blobs, search } = setup();
    search.failNext('upsert');

    const res = await post({ title: 't', content: 'c', areaId: 'a1' });

    expect(res.status).toBe(200);
    const { doc: saved } = await res.json();
    // 偽実装の既定の文言がそのまま syncError になる（実装の中立な文言はアダプタのテストで固定する）
    const syncError = 'memory knowledge search: upsert failed';
    expect(saved).toMatchObject({ syncStatus: 'failed', syncError });
    expect(await repos.knowledgeDocs.get(saved.id)).toMatchObject({ syncStatus: 'failed', syncError });
    expect(await getText(blobs, saved.gcsPath)).toBe('t\n\nc\n');
    expect(search.dump()).toEqual([]);
  });

  it('syncError は KnowledgeSearchError の中立な文言だけで、応答本文（cause）を含まない', async () => {
    const { repos, search } = setup();
    vi.spyOn(search, 'upsert').mockRejectedValueOnce(
      new KnowledgeSearchError('upsert', NEUTRAL, { cause: new Error(INTERNAL) }),
    );

    const res = await post({ title: 't', content: 'c', areaId: 'a1' });

    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(text).not.toContain('Discovery Engine');
    const { doc: saved } = JSON.parse(text);
    expect(saved.syncError).toBe(NEUTRAL);
    const stored = await repos.knowledgeDocs.get(saved.id);
    expect(stored?.syncError).toBe(NEUTRAL);
    // 中立な文言の裏の詳細は、ログには残る
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'knowledge.index_failed',
        error: expect.objectContaining({ message: NEUTRAL, cause: expect.objectContaining({ message: INTERNAL }) }),
      }),
    ]);
  });

  it('upsert が indexed を返すと synced と syncedAt で保存する', async () => {
    const { repos } = setup();
    __setKnowledgeSearchForTest(createMemoryKnowledgeSearch([], { indexOnUpsert: true }));
    const before = Date.now();

    const res = await post({ title: 't', content: 'c', areaId: 'a1' });

    const { doc: saved } = await res.json();
    expect(saved).toMatchObject({ syncStatus: 'synced' });
    expect(saved.syncedAt).toBeGreaterThanOrEqual(before);
    expect(saved.syncError).toBeUndefined();
    expect(await repos.knowledgeDocs.get(saved.id)).toEqual(saved);
  });

  it('KnowledgeSearchError 以外の例外では固定文言を記録し、詳細は応答に含めずログにだけ出す', async () => {
    const { repos, search } = setup();
    vi.spyOn(search, 'upsert').mockRejectedValueOnce(new Error(INTERNAL));

    const res = await post({ title: 't', content: 'c', areaId: 'a1' });

    const text = await res.text();
    expect(text).not.toContain('secret-project');
    const { doc: saved } = JSON.parse(text);
    expect(saved).toMatchObject({ syncStatus: 'failed', syncError: GENERIC });
    expect((await repos.knowledgeDocs.get(saved.id))?.syncError).toBe(GENERIC);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'knowledge.index_failed', operation: 'create', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });

  it('不正な areaId（キーとして不正）は 400 で、何も保存しない', async () => {
    const { repos, blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');

    const res = await post({ title: 't', content: 'c', areaId: '..' });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'invalid areaId' });
    expect(blobs.keys()).toEqual([]);
    expect(upsert).not.toHaveBeenCalled();
    expect(await repos.knowledgeDocs.list()).toEqual([]);
  });

  it('title / content / areaId が無ければ 400', async () => {
    setup();
    expect((await post({ title: 't', content: ' ', areaId: 'a1' })).status).toBe(400);
    expect((await post({ title: 't', content: 'c' })).status).toBe(400);
  });
});

describe('POST /api/knowledge の入力の検査', () => {
  it('本文が JSON でなければ 400（500 にしない）', async () => {
    setup();
    const res = await POST(
      new NextRequest('http://localhost/api/knowledge', {
        method: 'POST',
        body: '{"title":',
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
  });

  it.each([
    ['title が数値', { title: 1, content: 'c', areaId: 'a1' }, 'title は文字列で指定してください'],
    ['content が配列', { title: 't', content: ['c'], areaId: 'a1' }, 'content は文字列で指定してください'],
    ['areaId が null', { title: 't', content: 'c', areaId: null }, 'areaId は文字列で指定してください'],
  ])('%s は 400 で、何も保存しない', async (_label, body, error) => {
    const { repos, blobs } = setup();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error });
    expect(blobs.keys()).toEqual([]);
    expect(await repos.knowledgeDocs.list()).toEqual([]);
  });

  // '/' を含む値は、保存先のキー（knowledge/<areaId>/…）の階層をずらすので、キーを作る前に弾く
  it.each(['a1/sub', 'a1\\x', '.', '_x', 'x'.repeat(65)])('ID の形でない areaId（%j）は 400 で、何も保存しない', async (areaId) => {
    const { repos, blobs, search } = setup();
    const upsert = vi.spyOn(search, 'upsert');
    const res = await post({ title: 't', content: 'c', areaId });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'invalid areaId' });
    expect(blobs.keys()).toEqual([]);
    expect(upsert).not.toHaveBeenCalled();
    expect(await repos.knowledgeDocs.list()).toEqual([]);
  });

  it('存在しないエリアへの登録は 400 で、何も保存しない', async () => {
    const { repos, blobs } = setup();
    const res = await post({ title: 't', content: 'c', areaId: 'ghost' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: 'invalid areaId' });
    expect(blobs.keys()).toEqual([]);
    expect(await repos.knowledgeDocs.list()).toEqual([]);
  });

  it('横断ナレッジ（"_global"）は、エリアの記録が無くても登録できる', async () => {
    const { repos } = setup();
    const res = await post({ title: 't', content: 'c', areaId: '_global' });
    expect(res.status).toBe(200);
    const { doc: saved } = await res.json();
    expect(saved).toMatchObject({ areaId: '_global', gcsPath: `knowledge/_global/${saved.id}.txt` });
    expect(await repos.knowledgeDocs.get(saved.id)).toEqual(saved);
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    const { repos } = setup();
    vi.spyOn(repos.knowledgeDocs, 'save').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await post({ title: 't', content: 'c', areaId: 'a1' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to ingest knowledge' });
  });
});

describe('GET /api/knowledge', () => {
  it('pending は取り込み完了（markIndexed）後に synced へ昇格し、Repository にも反映する', async () => {
    const { repos, search } = setup(
      [doc('k1'), doc('k2', { createdAt: 2 })],
      [
        { docId: 'k1', areaId: 'a1', sourceKey: 'knowledge/a1/k1.txt', indexed: false },
        { docId: 'k2', areaId: 'a1', sourceKey: 'knowledge/a1/k2.txt', indexed: false },
      ],
    );

    const before = await (await get()).json();
    expect(before.docs.map((d: KnowledgeDoc) => [d.id, d.syncStatus])).toEqual([
      ['k2', 'pending'],
      ['k1', 'pending'],
    ]);

    search.markIndexed('knowledge/a1/k1.txt');
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    const after = await (await get()).json();
    expect(after.success).toBe(true);
    expect(after.docs.map((d: KnowledgeDoc) => [d.id, d.syncStatus, d.syncedAt])).toEqual([
      ['k2', 'pending', undefined],
      ['k1', 'synced', 5000],
    ]);
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ syncStatus: 'synced', syncedAt: 5000 });
    expect(await repos.knowledgeDocs.get('k2')).toMatchObject({ syncStatus: 'pending' });
  });

  it('areaId を指定するとそのエリアのものだけを返す', async () => {
    setup([doc('k1'), doc('g1', { areaId: '_global', gcsPath: 'knowledge/_global/g1.txt', syncStatus: 'synced' })]);
    const json = await (await get('?areaId=a1')).json();
    expect(json.docs.map((d: KnowledgeDoc) => d.id)).toEqual(['k1']);
  });

  it('取り込み状況の確認に失敗しても 200 で Repository の値を返す（昇格しない）', async () => {
    const { repos, search } = setup(
      [doc('k1')],
      [{ docId: 'k1', areaId: 'a1', sourceKey: 'knowledge/a1/k1.txt', indexed: true }],
    );
    search.failNext('findIndexed');

    const res = await get();

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.docs.map((d: KnowledgeDoc) => [d.id, d.syncStatus])).toEqual([['k1', 'pending']]);
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ syncStatus: 'pending' });
  });
});
