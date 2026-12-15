import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore, type MemoryBlobSeed } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { KnowledgeSearchError, __setKnowledgeSearchForTest } from '@/lib/search';
import { createMemoryKnowledgeSearch, type MemoryKnowledgeSeed } from '@/lib/search/memory';
import type { KnowledgeDoc } from '@/lib/types';
import {
  KNOWLEDGE_LOAD_TIMEOUT_MS,
  KNOWLEDGE_PAGE_SIZE,
  KNOWLEDGE_SNIPPET_MAX_CHARS,
  type KnowledgeTiming,
  filterByRelevance,
  loadKnowledgeBlocks,
  loadKnowledgeBody,
  searchKnowledgeForArea,
  stripKnowledgeTitle,
  toCitations,
} from './knowledge';
import type { KnowledgeBlock } from './types';

const doc = (id: string, areaId: string, extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc => ({
  id,
  title: `タイトル ${id}`,
  gcsPath: `knowledge/${areaId}/${id}.txt`,
  areaId,
  syncStatus: 'synced',
  createdAt: 1,
  ...extra,
});

const text = (body: string) => ({ body, contentType: 'text/plain; charset=utf-8' });

let logs: Record<string, unknown>[] = [];

function setup(options: {
  docs?: KnowledgeDoc[];
  blobs?: MemoryBlobSeed;
  index?: MemoryKnowledgeSeed[];
}) {
  const repos = createMemoryRepositories({ knowledgeDocs: options.docs ?? [] });
  const blobs = createMemoryBlobStore(options.blobs);
  const search = createMemoryKnowledgeSearch(options.index ?? [], { getBlobStore: () => blobs });
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  __setKnowledgeSearchForTest(search);
  return { repos, blobs, search };
}

beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    logs.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
  __setKnowledgeSearchForTest(null);
});

describe('定数', () => {
  it('検索件数 3・本文 800 文字', () => {
    expect(KNOWLEDGE_PAGE_SIZE).toBe(3);
    expect(KNOWLEDGE_SNIPPET_MAX_CHARS).toBe(800);
  });
});

describe('stripKnowledgeTitle', () => {
  it('タイトル + 空行の接頭辞を外し、末尾の改行をすべて除く', () => {
    expect(stripKnowledgeTitle('題\n\n本文です\n\n\n', '題')).toBe('本文です');
  });

  it('接頭辞が一致しなければそのまま（末尾の改行だけ除く）', () => {
    expect(stripKnowledgeTitle('別の題\n\n本文\n', '題')).toBe('別の題\n\n本文');
    expect(stripKnowledgeTitle('題\n本文\n', '題')).toBe('題\n本文');
  });

  it('本文中・先頭の改行と末尾の空白は残す', () => {
    expect(stripKnowledgeTitle('題\n\n\n本文\n続き  \n', '題')).toBe('\n本文\n続き  ');
  });

  it('接頭辞のみなら空文字', () => {
    expect(stripKnowledgeTitle('題\n\n', '題')).toBe('');
  });
});

describe('filterByRelevance', () => {
  const block = (id: string, score?: number): KnowledgeBlock => ({
    id,
    uri: `knowledge/a1/${id}.txt`,
    title: id,
    body: '',
    ...(score !== undefined ? { score } : {}),
  });

  it('しきい値未満を除き、しきい値ちょうどと score undefined は通す。順序は保つ', () => {
    const blocks = [block('a', 0.4), block('b', 0.5), block('c'), block('d', 0.9)];
    expect(filterByRelevance(blocks, 0.5).map((b) => b.id)).toEqual(['b', 'c', 'd']);
  });

  it('しきい値 0 ならすべて通す', () => {
    expect(filterByRelevance([block('a', 0), block('b')], 0)).toHaveLength(2);
  });
});

describe('toCitations', () => {
  it('タイトルだけを返す（本文の保存先のキー uri は返さない）', () => {
    expect(
      toCitations([{ id: 'k1', uri: 'knowledge/a1/k1.txt', title: 'T', body: 'B', score: 0.7 }])
    ).toEqual([{ title: 'T' }]);
  });

  it('タイトルが空（空白だけを含む）の文書は一覧に出さない', () => {
    expect(
      toCitations([
        { id: 'k1', uri: 'knowledge/a1/k1.txt', title: '', body: 'B' },
        { id: 'k2', uri: 'knowledge/a1/k2.txt', title: '  ', body: 'B' },
        { id: 'k3', uri: 'knowledge/a1/k3.txt', title: '料金', body: 'B' },
        // 記録が壊れていてタイトルが文字列でないもの
        { id: 'k4', uri: 'knowledge/a1/k4.txt', title: 4 as unknown as string, body: 'B' },
      ])
    ).toEqual([{ title: '料金' }]);
  });
});

describe('loadKnowledgeBody', () => {
  it('BlobStore から読み、タイトル接頭辞と末尾改行を除く', async () => {
    const d = doc('k1', 'a1');
    setup({ blobs: { [d.gcsPath]: text(`${d.title}\n\n本文\n`) } });
    expect(await loadKnowledgeBody(d)).toBe('本文');
  });

  it('本文が無ければ throw', async () => {
    setup({});
    await expect(loadKnowledgeBody(doc('k1', 'a1'))).rejects.toThrow('knowledge body not found');
  });
});

describe('loadKnowledgeBlocks', () => {
  it('ヒットの順に、メタと本文からブロックを作る（uri は gcsPath、score はあるときだけ）', async () => {
    const d1 = doc('k1', 'a1');
    const d2 = doc('k2', '_global');
    setup({
      docs: [d1, d2],
      blobs: {
        [d1.gcsPath]: text(`${d1.title}\n\n本文1\n`),
        [d2.gcsPath]: text(`${d2.title}\n\n本文2\n`),
      },
    });
    const blocks = await loadKnowledgeBlocks([{ docId: 'k2' }, { docId: 'k1', score: 0.8 }]);
    expect(blocks).toEqual([
      { id: 'k2', uri: 'knowledge/_global/k2.txt', title: 'タイトル k2', body: '本文2' },
      { id: 'k1', uri: 'knowledge/a1/k1.txt', title: 'タイトル k1', body: '本文1', score: 0.8 },
    ]);
    expect(blocks.every((b) => !b.uri.includes('://'))).toBe(true);
  });

  it('本文は 800 文字で切る', async () => {
    const d = doc('k1', 'a1');
    setup({ docs: [d], blobs: { [d.gcsPath]: text(`${d.title}\n\n${'あ'.repeat(1000)}`) } });
    const [block] = await loadKnowledgeBlocks([{ docId: 'k1' }]);
    expect(block.body).toBe('あ'.repeat(800));
  });

  it('メタが無い文書は warn なしで除外する', async () => {
    setup({});
    expect(await loadKnowledgeBlocks([{ docId: 'missing' }])).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('メタの読み込みに失敗した文書は warn を残して除外する', async () => {
    const { repos } = setup({});
    vi.spyOn(repos.knowledgeDocs, 'get').mockRejectedValue(new Error('boom'));
    expect(await loadKnowledgeBlocks([{ docId: 'k1' }])).toEqual([]);
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'chat.knowledge_meta_load_failed',
        docId: 'k1',
        error: 'boom',
      }),
    ]);
  });

  it('本文が無い文書は warn を残して除外し、他の文書は返す', async () => {
    const d1 = doc('k1', 'a1');
    const d2 = doc('k2', 'a1');
    setup({ docs: [d1, d2], blobs: { [d2.gcsPath]: text('本文2') } });
    const blocks = await loadKnowledgeBlocks([{ docId: 'k1' }, { docId: 'k2' }]);
    expect(blocks.map((b) => b.id)).toEqual(['k2']);
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'chat.knowledge_body_load_failed',
        docId: 'k1',
        gcsPath: 'knowledge/a1/k1.txt',
        error: 'knowledge body not found',
      }),
    ]);
  });
});

describe('loadKnowledgeBlocks: 時間切れと所要時間', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('メタ・本文の所要時間を timing に書く（時計は差し替えられる）', async () => {
    const d1 = doc('k1', 'a1');
    const { repos, blobs } = setup({ docs: [d1], blobs: { [d1.gcsPath]: text('本文1') } });
    let t = 0;
    // メタの読み込みに 30、本文の読み込みに 70 かかったことにする
    const getMeta = repos.knowledgeDocs.get.bind(repos.knowledgeDocs);
    vi.spyOn(repos.knowledgeDocs, 'get').mockImplementation(async (id) => {
      t += 30;
      return getMeta(id);
    });
    const getBytes = blobs.getBytes.bind(blobs);
    vi.spyOn(blobs, 'getBytes').mockImplementation(async (key) => {
      t += 70;
      return getBytes(key);
    });
    const timing: KnowledgeTiming = {};
    const blocks = await loadKnowledgeBlocks([{ docId: 'k1' }], { timing, now: () => t });
    expect(blocks.map((b) => b.id)).toEqual(['k1']);
    expect(timing).toEqual({ metaMs: 30, bodyMs: 70 });
  });

  it('メタの読み込みが時間内に終わらなければ、reason: timeout の warn を残して除外する', async () => {
    vi.useFakeTimers();
    const { repos } = setup({});
    vi.spyOn(repos.knowledgeDocs, 'get').mockReturnValue(new Promise(() => {}));
    const promise = loadKnowledgeBlocks([{ docId: 'k1' }]);
    await vi.advanceTimersByTimeAsync(KNOWLEDGE_LOAD_TIMEOUT_MS);
    expect(await promise).toEqual([]);
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'chat.knowledge_meta_load_failed',
        docId: 'k1',
        reason: 'timeout',
        error: `knowledge load timed out after ${KNOWLEDGE_LOAD_TIMEOUT_MS}ms`,
      }),
    ]);
  });

  it('本文の読み込みが時間内に終わらなければ、その文書だけを reason: timeout の warn を残して除外する', async () => {
    vi.useFakeTimers();
    const d1 = doc('k1', 'a1');
    const d2 = doc('k2', 'a1');
    const { blobs } = setup({ docs: [d1, d2], blobs: { [d1.gcsPath]: text('本文1'), [d2.gcsPath]: text('本文2') } });
    const getBytes = blobs.getBytes.bind(blobs);
    vi.spyOn(blobs, 'getBytes').mockImplementation((key) =>
      key === d1.gcsPath ? new Promise(() => {}) : getBytes(key)
    );
    const promise = loadKnowledgeBlocks([{ docId: 'k1' }, { docId: 'k2' }]);
    await vi.advanceTimersByTimeAsync(KNOWLEDGE_LOAD_TIMEOUT_MS - 1);
    expect(logs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await promise).map((b) => b.id)).toEqual(['k2']);
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'chat.knowledge_body_load_failed',
        docId: 'k1',
        gcsPath: d1.gcsPath,
        reason: 'timeout',
      }),
    ]);
  });

  it('時間切れ以外の失敗の warn には reason を付けない', async () => {
    const { repos } = setup({});
    vi.spyOn(repos.knowledgeDocs, 'get').mockRejectedValue('not an error');
    expect(await loadKnowledgeBlocks([{ docId: 'k1' }])).toEqual([]);
    expect(logs[0]).not.toHaveProperty('reason');
    expect(logs[0]).toMatchObject({ error: 'not an error' });
  });
});

describe('searchKnowledgeForArea', () => {
  const d1 = doc('k1', 'a1');
  const d2 = doc('k2', 'a2');
  const d3 = doc('k3', '_global');
  const base = () => ({
    docs: [d1, d2, d3],
    blobs: {
      [d1.gcsPath]: text(`${d1.title}\n\n本文1`),
      [d2.gcsPath]: text(`${d2.title}\n\n本文2`),
      [d3.gcsPath]: text(`${d3.title}\n\n本文3`),
    },
    index: [
      { docId: 'k1', areaId: 'a1', sourceKey: d1.gcsPath, score: 0.9 },
      { docId: 'k2', areaId: 'a2', sourceKey: d2.gcsPath, score: 0.8 },
      { docId: 'k3', areaId: '_global', sourceKey: d3.gcsPath, score: 0.7 },
    ],
  });

  it('areaId を渡すと、そのエリアと全エリア共通のものだけを検索する', async () => {
    const { search } = setup(base());
    const spy = vi.spyOn(search, 'search');
    const blocks = await searchKnowledgeForArea('  質問  ', 'a1');
    expect(spy).toHaveBeenCalledWith({ text: '質問', areaId: 'a1', limit: KNOWLEDGE_PAGE_SIZE });
    expect(blocks.map((b) => b.id)).toEqual(['k1', 'k3']);
  });

  it('areaId が undefined・空文字なら areaId なし（全件）で検索する', async () => {
    const { search } = setup(base());
    const spy = vi.spyOn(search, 'search');
    expect((await searchKnowledgeForArea('質問', undefined)).map((b) => b.id)).toEqual([
      'k1',
      'k2',
      'k3',
    ]);
    await searchKnowledgeForArea('質問', '');
    expect(spy.mock.calls.map(([q]) => q)).toEqual([
      { text: '質問', areaId: undefined, limit: 3 },
      { text: '質問', areaId: undefined, limit: 3 },
    ]);
  });

  it('上位 3 件まで', async () => {
    const extra = doc('k4', 'a1');
    const seed = base();
    seed.docs.push(extra);
    seed.index.push({ docId: 'k4', areaId: 'a1', sourceKey: extra.gcsPath, score: 0.95 });
    setup({ ...seed, blobs: { ...seed.blobs, [extra.gcsPath]: text('本文4') } });
    expect((await searchKnowledgeForArea('質問', undefined)).map((b) => b.id)).toEqual([
      'k4',
      'k1',
      'k2',
    ]);
  });

  it('質問が空白だけなら検索せず空配列', async () => {
    const { search } = setup(base());
    const spy = vi.spyOn(search, 'search');
    expect(await searchKnowledgeForArea('   ', 'a1')).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('ヒット 0 件なら空配列', async () => {
    setup({});
    expect(await searchKnowledgeForArea('質問', 'a1')).toEqual([]);
  });

  it('検索の失敗はそのまま投げる（検索の所要時間は書く）', async () => {
    const { search } = setup(base());
    search.failNext('search', '検索に失敗しました');
    const timing: KnowledgeTiming = {};
    await expect(searchKnowledgeForArea('質問', 'a1', { timing, now: () => 0 })).rejects.toBeInstanceOf(
      KnowledgeSearchError
    );
    expect(timing).toEqual({ searchMs: 0 });
  });

  it('検索・メタ・本文の所要時間を timing に書く', async () => {
    setup(base());
    let t = 0;
    const now = () => (t += 10);
    const timing: KnowledgeTiming = {};
    await searchKnowledgeForArea('質問', 'a1', { timing, now });
    expect(timing).toEqual({ searchMs: 10, metaMs: 10, bodyMs: 10 });
  });

  it('ヒット 0 件なら、検索の所要時間だけを書く', async () => {
    setup({});
    const timing: KnowledgeTiming = {};
    await searchKnowledgeForArea('質問', 'a1', { timing });
    expect(Object.keys(timing)).toEqual(['searchMs']);
  });
});
