/**
 * POST /api/knowledge を本物のハイブリッド検索（createHybridKnowledgeSearch）で通すテスト。
 * 索引レコードは memory の Repository（knowledgeIndex）に、埋め込みは偽実装（createFakeEmbeddingClient）にする。
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setBlobStoreForTest, getBlobStore } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { createFakeEmbeddingClient } from '@/lib/embedding/fake';
import { __setKnowledgeSearchForTest } from '@/lib/search';
import { EMBEDDING_FAILED_MESSAGE, createHybridKnowledgeSearch } from '@/lib/search/hybridKnowledgeSearch';
import type { KnowledgeDoc } from '@/lib/types';
import { POST } from './route';

function setup() {
  // 登録先のエリア a1 を持たせる（実在しないエリアへの登録は 400 になるため）
  const repos = createMemoryRepositories({ areas: [{ id: 'a1', name: 'エリア', createdAt: 1 }] });
  const blobs = createMemoryBlobStore();
  const embedding = createFakeEmbeddingClient();
  const search = createHybridKnowledgeSearch({
    store: repos.knowledgeIndex,
    embedding,
    getBlobStore,
    logger: { info: () => {}, warn: () => {} },
  });
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  __setKnowledgeSearchForTest(search);
  return { repos, embedding, search };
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

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
  __setKnowledgeSearchForTest(null);
});

describe('POST /api/knowledge（hybrid）', () => {
  it('成功 → synced（syncedAt あり）で保存し、直後の検索にその docId が出る', async () => {
    const { repos, embedding, search } = setup();

    const res = await post({ title: '駐車場の料金', content: '1 時間 200 円です', areaId: 'a1' });

    expect(res.status).toBe(200);
    const saved: KnowledgeDoc = (await res.json()).doc;
    expect(saved).toMatchObject({ areaId: 'a1', syncStatus: 'synced', syncedAt: expect.any(Number) });
    expect(saved.syncError).toBeUndefined();
    expect(await repos.knowledgeDocs.get(saved.id)).toEqual(saved);
    expect(embedding.calls.map((c) => c.purpose)).toEqual(['document']);

    const record = await repos.knowledgeIndex.get(saved.id);
    expect(record?.embedding).toMatchObject({ model: 'fake-embedding' });

    const hits = await search.search({ text: '駐車場 料金', areaId: 'a1', limit: 3 });
    expect(hits.map((h) => h.docId)).toContain(saved.id);
  });

  it('埋め込みの失敗 → failed と EMBEDDING_FAILED_MESSAGE。ベクトルなしで索引には残り、検索に出る', async () => {
    const { repos, embedding, search } = setup();
    embedding.failNext('rate_limit');

    const res = await post({ title: '駐車場の料金', content: '1 時間 200 円です', areaId: 'a1' });

    expect(res.status).toBe(200);
    const saved: KnowledgeDoc = (await res.json()).doc;
    expect(saved).toMatchObject({ syncStatus: 'failed', syncError: EMBEDDING_FAILED_MESSAGE });
    expect(saved.syncedAt).toBeUndefined();
    expect(await repos.knowledgeDocs.get(saved.id)).toMatchObject({
      syncStatus: 'failed',
      syncError: EMBEDDING_FAILED_MESSAGE,
    });

    const record = await repos.knowledgeIndex.get(saved.id);
    expect(record).not.toBeNull();
    expect(record?.embedding).toBeUndefined();

    const hits = await search.search({ text: '駐車場 料金', areaId: 'a1', limit: 3 });
    expect(hits.map((h) => h.docId)).toContain(saved.id);
  });
});
