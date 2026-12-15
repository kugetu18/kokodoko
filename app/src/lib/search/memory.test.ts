import { describe, expect, it } from 'vitest';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import type { BlobStore } from '@/lib/blob/types';
import { createMemoryKnowledgeSearch } from './memory';
import { NEUTRAL_MESSAGES } from './messages';
import { KnowledgeSearchError } from './types';

const txt = (body: string) => ({ body, contentType: 'text/plain; charset=utf-8' });

describe('createMemoryKnowledgeSearch: search', () => {
  const seed = [
    { docId: 'a1-doc', areaId: 'a1', sourceKey: 'knowledge/a1/a1-doc.txt', score: 0.9 },
    { docId: 'a2-doc', areaId: 'a2', sourceKey: 'knowledge/a2/a2-doc.txt', score: 0.8 },
    { docId: 'g-doc', areaId: GLOBAL_AREA_ID, sourceKey: `knowledge/${GLOBAL_AREA_ID}/g-doc.txt`, score: 0.7 },
  ];

  it('areaId を指定したら、そのエリアと GLOBAL_AREA_ID のものだけを返す', async () => {
    const search = createMemoryKnowledgeSearch(seed);
    const hits = await search.search({ text: 'q', areaId: 'a1', limit: 10 });
    expect(hits).toEqual([
      { docId: 'a1-doc', score: 0.9 },
      { docId: 'g-doc', score: 0.7 },
    ]);
  });

  it('areaId を省略したら全件が対象', async () => {
    const search = createMemoryKnowledgeSearch(seed);
    const hits = await search.search({ text: 'q', limit: 10 });
    expect(hits.map((h) => h.docId)).toEqual(['a1-doc', 'a2-doc', 'g-doc']);
  });

  it('スコアの降順で limit 件まで返す', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'low', areaId: 'a1', sourceKey: 'k/low', score: 0.2 },
      { docId: 'high', areaId: 'a1', sourceKey: 'k/high', score: 0.9 },
      { docId: 'mid', areaId: 'a1', sourceKey: 'k/mid', score: 0.5 },
    ]);
    expect((await search.search({ text: 'q', limit: 2 })).map((h) => h.docId)).toEqual(['high', 'mid']);
  });

  it('取り込み中（indexed: false）の文書は返さない', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/d1', score: 0.9, indexed: false },
    ]);
    expect(await search.search({ text: 'q', limit: 3 })).toEqual([]);
  });

  it('score が無ければ、質問の語が本文に含まれる割合（0.1 刻み）で当て、1 語も無ければ返さない', async () => {
    const store = createMemoryBlobStore({
      'knowledge/a1/d1.txt': txt('トイレ\n\n1 階の奥にあります'),
      'knowledge/a1/d2.txt': txt('駐車場\n\n正面にあります'),
      'knowledge/a1/d3.txt': txt('売店\n\n2 階'),
    });
    const search = createMemoryKnowledgeSearch(
      [
        { docId: 'd1', areaId: 'a1', sourceKey: 'knowledge/a1/d1.txt' },
        { docId: 'd2', areaId: 'a1', sourceKey: 'knowledge/a1/d2.txt' },
        { docId: 'd3', areaId: 'a1', sourceKey: 'knowledge/a1/d3.txt' },
      ],
      { getBlobStore: () => store },
    );
    expect(await search.search({ text: 'トイレ 奥 エレベーター', limit: 3 })).toEqual([{ docId: 'd1', score: 0.7 }]);
  });

  it('getBlobStore を省略したら score を指定した文書だけが当たる', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/d1' },
      { docId: 'd2', areaId: 'a1', sourceKey: 'k/d2', score: 0.4 },
    ]);
    expect(await search.search({ text: 'q', limit: 3 })).toEqual([{ docId: 'd2', score: 0.4 }]);
  });
});

describe('createMemoryKnowledgeSearch: indexer', () => {
  const entry = { docId: 'd1', areaId: 'a1', source: { key: 'knowledge/a1/d1.txt' } };

  it('upsert 直後は取り込み中で、markIndexed で完了になる', async () => {
    const search = createMemoryKnowledgeSearch();
    await search.upsert(entry);
    expect((await search.findIndexed([entry.source])).size).toBe(0);
    search.markIndexed(entry.source.key);
    expect([...(await search.findIndexed([entry.source]))]).toEqual([entry.source.key]);
  });

  it('indexOnUpsert: true なら upsert 直後から完了', async () => {
    const search = createMemoryKnowledgeSearch([], { indexOnUpsert: true });
    await search.upsert(entry);
    expect((await search.findIndexed([entry.source])).has(entry.source.key)).toBe(true);
  });

  it('upsert の戻り値: 既定は accepted、indexOnUpsert: true なら indexed', async () => {
    expect(await createMemoryKnowledgeSearch().upsert(entry)).toEqual({ status: 'accepted' });
    expect(await createMemoryKnowledgeSearch([], { indexOnUpsert: true }).upsert(entry)).toEqual({
      status: 'indexed',
    });
  });

  it('upsert は同じ docId を置き換える', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'old', sourceKey: 'knowledge/old/d1.txt', score: 0.5 },
    ]);
    await search.upsert(entry);
    expect(search.dump()).toEqual([
      { docId: 'd1', areaId: 'a1', sourceKey: 'knowledge/a1/d1.txt', indexed: false },
    ]);
  });

  it('markIndexed は該当が無ければ例外', () => {
    const search = createMemoryKnowledgeSearch();
    expect(() => search.markIndexed('nope')).toThrow();
  });

  it('findIndexed は渡した key のうち取り込み済みのものだけを返す', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/1' },
      { docId: 'd2', areaId: 'a1', sourceKey: 'k/2', indexed: false },
      { docId: 'd3', areaId: 'a1', sourceKey: 'k/3' },
    ]);
    const found = await search.findIndexed([{ key: 'k/1' }, { key: 'k/2' }, { key: 'k/9' }]);
    expect([...found]).toEqual(['k/1']);
  });

  it('removeBySource は key が一致する文書をすべて消して件数を返す。無ければ 0', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/shared' },
      { docId: 'legacy', areaId: 'a1', sourceKey: 'k/shared' },
      { docId: 'd2', areaId: 'a1', sourceKey: 'k/other' },
    ]);
    expect(await search.removeBySource({ key: 'k/shared' })).toBe(2);
    expect(await search.removeBySource({ key: 'k/shared' })).toBe(0);
    expect(search.dump().map((s) => s.docId)).toEqual(['d2']);
  });
});

describe('createMemoryKnowledgeSearch: failNext', () => {
  it('次の 1 回だけ、指定した操作を KnowledgeSearchError で失敗させる', async () => {
    const search = createMemoryKnowledgeSearch([{ docId: 'd1', areaId: 'a1', sourceKey: 'k/1', score: 0.5 }]);
    search.failNext('search', 'boom');
    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect((err as KnowledgeSearchError).operation).toBe('search');
    expect((err as Error).message).toBe('boom');
    expect(await search.search({ text: 'q', limit: 3 })).toHaveLength(1);
  });

  it('他の操作には影響せず、失敗した操作は状態を変えない', async () => {
    const search = createMemoryKnowledgeSearch([{ docId: 'd1', areaId: 'a1', sourceKey: 'k/1' }]);
    search.failNext('remove');
    search.failNext('upsert');
    search.failNext('findIndexed');
    expect((await search.findIndexed([{ key: 'k/1' }]).catch((e: unknown) => e))).toBeInstanceOf(KnowledgeSearchError);
    await expect(search.removeBySource({ key: 'k/1' })).rejects.toMatchObject({ operation: 'remove' });
    await expect(
      search.upsert({ docId: 'd2', areaId: 'a1', source: { key: 'k/2' } }),
    ).rejects.toMatchObject({ operation: 'upsert' });
    expect(search.dump().map((s) => s.docId)).toEqual(['d1']);
    expect(await search.removeBySource({ key: 'k/1' })).toBe(1);
  });

  it('注入した失敗は通常の例外として起こして包むので、cause に注入した文言の Error が残る', async () => {
    const search = createMemoryKnowledgeSearch();
    search.failNext('upsert', 'boom');
    const err = await search
      .upsert({ docId: 'd1', areaId: 'a1', source: { key: 'k/1' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'upsert', message: 'boom' });
    const cause = (err as KnowledgeSearchError).cause;
    expect(cause).toBeInstanceOf(Error);
    expect(cause).not.toBeInstanceOf(KnowledgeSearchError);
    expect((cause as Error).message).toBe('boom');
  });
});

describe('createMemoryKnowledgeSearch: 依存先の失敗', () => {
  const seed = [{ docId: 'd1', areaId: 'a1', sourceKey: 'knowledge/a1/d1.txt' }];

  /** 本文の読み取り（getBytes）で、渡した値を必ず投げる BlobStore。 */
  function throwingBlobStore(thrown: unknown): BlobStore {
    return { ...createMemoryBlobStore(), getBytes: () => Promise.reject(thrown) };
  }

  it('BlobStore の通常の例外は search の KnowledgeSearchError に包み、文言は中立にして元の例外を cause に残す', async () => {
    const original = new Error('bucket unreachable: secret-bucket');
    const search = createMemoryKnowledgeSearch(seed, { getBlobStore: () => throwingBlobStore(original) });

    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'search', message: NEUTRAL_MESSAGES.search });
    expect((err as KnowledgeSearchError).cause).toBe(original);
  });

  it('getBlobStore 自体の通常の例外も search の KnowledgeSearchError に包む', async () => {
    const original = new Error('blob store is not configured');
    const search = createMemoryKnowledgeSearch(seed, {
      getBlobStore: () => {
        throw original;
      },
    });

    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'search', message: NEUTRAL_MESSAGES.search });
    expect((err as KnowledgeSearchError).cause).toBe(original);
  });

  it('既に KnowledgeSearchError のものは包み直さず、同じ例外をそのまま投げる', async () => {
    const original = new KnowledgeSearchError('upsert', 'already wrapped', { cause: new Error('inner') });
    const search = createMemoryKnowledgeSearch(seed, { getBlobStore: () => throwingBlobStore(original) });

    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);

    // 操作名も文言も元のまま（search で包み直していない）
    expect(err).toBe(original);
    expect(err).toMatchObject({ operation: 'upsert', message: 'already wrapped' });
  });

  it('Error ではない値が投げられても KnowledgeSearchError に包み、その値を cause に残す', async () => {
    const search = createMemoryKnowledgeSearch(seed, { getBlobStore: () => throwingBlobStore('plain string') });

    const err = await search.search({ text: 'q', limit: 3 }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(KnowledgeSearchError);
    expect(err).toMatchObject({ operation: 'search', message: NEUTRAL_MESSAGES.search });
    expect((err as KnowledgeSearchError).cause).toBe('plain string');
  });
});

describe('createMemoryKnowledgeSearch: dump', () => {
  it('seed の既定値（indexed: true）を補い、複製を返す', () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/1' },
      { docId: 'd2', areaId: 'a1', sourceKey: 'k/2', indexed: false, score: 0.3 },
    ]);
    const dumped = search.dump();
    expect(dumped).toEqual([
      { docId: 'd1', areaId: 'a1', sourceKey: 'k/1', indexed: true },
      { docId: 'd2', areaId: 'a1', sourceKey: 'k/2', indexed: false, score: 0.3 },
    ]);
    dumped[0].areaId = 'changed';
    expect(search.dump()[0].areaId).toBe('a1');
  });
});
