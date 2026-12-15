import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { __setKnowledgeSearchForTest } from '@/lib/search';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';
import type { KnowledgeDoc } from '@/lib/types';
import { syncPendingKnowledgeDocs } from './sync';

const doc = (id: string, extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id,
  title: `タイトル ${id}`,
  gcsPath: `knowledge/a1/${id}.txt`,
  areaId: 'a1',
  syncStatus: 'pending',
  createdAt: 1,
  ...extra,
});

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setKnowledgeSearchForTest(null);
});

describe('syncPendingKnowledgeDocs', () => {
  it('pending が無ければ索引に問い合わせず、そのまま返す', async () => {
    const docs = [doc('k1', { syncStatus: 'synced', syncedAt: 5 }), doc('k2', { syncStatus: 'failed' })];
    __setRepositoriesForTest(createMemoryRepositories({ knowledgeDocs: docs }));
    const search = createMemoryKnowledgeSearch();
    search.failNext('findIndexed');
    __setKnowledgeSearchForTest(search);

    const out = await syncPendingKnowledgeDocs(docs, 'test');

    expect(out).toBe(docs);
    expect(warn).not.toHaveBeenCalled();
    // failNext が消費されていない = findIndexed を呼んでいない
    await expect(search.findIndexed([])).rejects.toThrow();
  });

  it('取り込み済みの pending だけを synced に昇格させ、Repository にも反映する（並び順は保つ）', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234);
    const docs = [doc('k1'), doc('k2'), doc('k3', { syncStatus: 'failed', syncError: 'x' })];
    const repos = createMemoryRepositories({ knowledgeDocs: docs });
    __setRepositoriesForTest(repos);
    __setKnowledgeSearchForTest(
      createMemoryKnowledgeSearch([
        { docId: 'k1', areaId: 'a1', sourceKey: 'knowledge/a1/k1.txt', indexed: true },
        { docId: 'k2', areaId: 'a1', sourceKey: 'knowledge/a1/k2.txt', indexed: false },
        { docId: 'k3', areaId: 'a1', sourceKey: 'knowledge/a1/k3.txt', indexed: true },
      ]),
    );

    const out = await syncPendingKnowledgeDocs(docs, 'test');

    expect(out.map((d) => [d.id, d.syncStatus, d.syncedAt])).toEqual([
      ['k1', 'synced', 1234],
      ['k2', 'pending', undefined],
      ['k3', 'failed', undefined],
    ]);
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ syncStatus: 'synced', syncedAt: 1234 });
    expect(await repos.knowledgeDocs.get('k2')).toMatchObject({ syncStatus: 'pending' });
    // failed は索引にあっても触らない
    expect(await repos.knowledgeDocs.get('k3')).toMatchObject({ syncStatus: 'failed', syncError: 'x' });
  });

  it('取り込み状況の確認に失敗したら warn を出し、渡された一覧をそのまま返す', async () => {
    const docs = [doc('k1')];
    const repos = createMemoryRepositories({ knowledgeDocs: docs });
    __setRepositoriesForTest(repos);
    const search = createMemoryKnowledgeSearch([
      { docId: 'k1', areaId: 'a1', sourceKey: 'knowledge/a1/k1.txt', indexed: true },
    ]);
    search.failNext('findIndexed');
    __setKnowledgeSearchForTest(search);

    const out = await syncPendingKnowledgeDocs(docs, 'test-label');

    expect(out).toBe(docs);
    expect(await repos.knowledgeDocs.get('k1')).toMatchObject({ syncStatus: 'pending' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('[test-label]');
  });

  it('Repository の更新に失敗しても、昇格後の一覧を返す', async () => {
    // レコードの無い pending（更新は NotFoundError で失敗する）
    const docs = [doc('ghost')];
    __setRepositoriesForTest(createMemoryRepositories({}));
    __setKnowledgeSearchForTest(
      createMemoryKnowledgeSearch([
        { docId: 'ghost', areaId: 'a1', sourceKey: 'knowledge/a1/ghost.txt', indexed: true },
      ]),
    );

    const out = await syncPendingKnowledgeDocs(docs, 'test');

    expect(out[0]).toMatchObject({ id: 'ghost', syncStatus: 'synced' });
  });
});
