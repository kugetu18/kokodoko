import { describe, expect, it, vi } from 'vitest';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { createMemoryRepositories } from '@/lib/data/memory';
import { EmbeddingError } from '@/lib/embedding';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';
import { KnowledgeSearchError } from '@/lib/search/types';
import type { KnowledgeDoc } from '@/lib/types';
import type { KnowledgeEntry, KnowledgeIndexRecord, KnowledgeSource, UpsertResult } from '@/lib/search/types';
import {
  GENERIC_FAILURE_MESSAGE,
  MAX_RATE_LIMIT_RETRIES,
  MISSING_BODY_MESSAGE,
  runReindex,
  type DryRunReport,
  type ReindexDeps,
  type ReindexSummary,
} from './plan';

const txt = (body: string) => ({ body, contentType: 'text/plain; charset=utf-8' });
const keyOf = (area: string, id: string) => `knowledge/${area}/${id}.txt`;

function doc(id: string, areaId = 'a1', extra: Partial<KnowledgeDoc> = {}): KnowledgeDoc {
  return { id, title: id, gcsPath: keyOf(areaId, id), areaId, syncStatus: 'pending', createdAt: 1000, ...extra };
}

function record(docId: string, embedding?: KnowledgeIndexRecord['embedding']): KnowledgeIndexRecord {
  return { docId, areaId: 'a1', sourceKey: keyOf('a1', docId), text: 't', contentHash: 'h', updatedAt: 1, ...(embedding ? { embedding } : {}) };
}

type Upsert = (entry: KnowledgeEntry) => Promise<UpsertResult>;

function setup(opts: {
  docs: KnowledgeDoc[];
  bodies?: Record<string, string>;
  index?: KnowledgeIndexRecord[];
  upsert?: Upsert;
  deps?: Partial<ReindexDeps>;
}) {
  const repos = createMemoryRepositories({ knowledgeDocs: opts.docs, knowledgeIndex: opts.index });
  const blob = createMemoryBlobStore(
    Object.fromEntries(
      opts.docs.filter((d) => (opts.bodies ?? {})[d.id] !== undefined || !opts.bodies).map((d) => [d.gcsPath, txt(opts.bodies?.[d.id] ?? `本文 ${d.id}`)]),
    ),
  );
  const upsert = vi.fn<Upsert>(opts.upsert ?? (async () => ({ status: 'indexed', embedding: 'created' })));
  const removeBySource = vi.fn(async (_source: KnowledgeSource) => 0);
  const update = vi.spyOn(repos.knowledgeDocs, 'update');
  const del = vi.spyOn(repos.knowledgeIndex, 'delete');
  const logs: string[] = [];
  const sleeps: number[] = [];
  const deps: ReindexDeps = {
    docs: repos.knowledgeDocs,
    index: repos.knowledgeIndex,
    search: { upsert, removeBySource },
    blob,
    log: (l) => logs.push(l),
    now: () => 5000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...opts.deps,
  };
  return { repos, upsert, removeBySource, update, del, deps, logs, sleeps };
}

async function summaryOf(options: Parameters<typeof runReindex>[0], deps: ReindexDeps): Promise<ReindexSummary> {
  const r = await runReindex(options, deps);
  if (r.dryRun) throw new Error('dry-run ではない結果のはず');
  return r.summary;
}

const RUN = { dryRun: false, force: false } as const;

describe('runReindex: 書き込みあり', () => {
  it('indexed は synced（syncedAt を付け、syncError を消す）。embedding の内訳を数える', async () => {
    const results: UpsertResult[] = [
      { status: 'indexed', embedding: 'created' },
      { status: 'indexed', embedding: 'reused' },
      { status: 'indexed', embedding: 'none' },
    ];
    const { repos, deps, upsert } = setup({
      docs: [doc('d1', 'a1', { syncStatus: 'failed', syncError: '古いエラー' }), doc('d2'), doc('d3')],
      upsert: async () => results.shift()!,
    });
    const s = await summaryOf(RUN, deps);
    expect(s).toEqual({ total: 3, embedded: 1, reused: 1, bm25Only: 1, accepted: 0, missingBody: 0, failed: 0 });
    expect(upsert).toHaveBeenCalledWith({ docId: 'd1', areaId: 'a1', source: { key: keyOf('a1', 'd1') } });
    const after = await repos.knowledgeDocs.get('d1');
    expect(after).toMatchObject({ syncStatus: 'synced', syncedAt: 5000 });
    expect(after).not.toHaveProperty('syncError');
  });

  it('syncStatus に関わらず全件を処理する（synced も対象）', async () => {
    const { deps, upsert } = setup({ docs: [doc('d1', 'a1', { syncStatus: 'synced', syncedAt: 1 }), doc('d2')] });
    await summaryOf(RUN, deps);
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('accepted は pending に戻す（syncedAt を消す）', async () => {
    const { repos, deps } = setup({
      docs: [doc('d1', 'a1', { syncStatus: 'synced', syncedAt: 1, syncError: 'x' })],
      upsert: async () => ({ status: 'accepted' }),
    });
    const s = await summaryOf(RUN, deps);
    expect(s.accepted).toBe(1);
    const after = await repos.knowledgeDocs.get('d1');
    expect(after?.syncStatus).toBe('pending');
    expect(after).not.toHaveProperty('syncedAt');
    expect(after).not.toHaveProperty('syncError');
  });

  it('memory 実装（indexOnUpsert: true / false）でも synced / pending になる', async () => {
    for (const [indexOnUpsert, expected] of [[true, 'synced'], [false, 'pending']] as const) {
      const base = setup({ docs: [doc('d1')] });
      const search = createMemoryKnowledgeSearch([], { indexOnUpsert });
      await summaryOf(RUN, { ...base.deps, search });
      expect((await base.repos.knowledgeDocs.get('d1'))?.syncStatus).toBe(expected);
    }
  });

  it('本文が無ければ upsert せず failed と固定文言にし、missingBody に数える（failed には数えない）', async () => {
    const { repos, deps, upsert } = setup({ docs: [doc('d1'), doc('d2')], bodies: { d2: 'あり' } });
    const s = await summaryOf(RUN, deps);
    expect(s).toMatchObject({ total: 2, missingBody: 1, embedded: 1, failed: 0 });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(await repos.knowledgeDocs.get('d1')).toMatchObject({ syncStatus: 'failed', syncError: MISSING_BODY_MESSAGE });
  });

  it('KnowledgeSearchError は message をそのまま syncError にして failed', async () => {
    const { repos, deps } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        throw new KnowledgeSearchError('upsert', '埋め込みの作成に失敗しました。キーワード検索だけで使われます', {
          cause: new EmbeddingError('auth', 'secret detail'),
        });
      },
    });
    const s = await summaryOf(RUN, deps);
    expect(s.failed).toBe(1);
    expect(await repos.knowledgeDocs.get('d1')).toMatchObject({
      syncStatus: 'failed',
      syncError: '埋め込みの作成に失敗しました。キーワード検索だけで使われます',
    });
  });

  it('それ以外の例外は固定文言（詳細は syncError に入れない。ログには出す）', async () => {
    const { repos, deps, logs } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        throw new Error('GEMINI_PROJECT_ID が未設定です');
      },
    });
    const s = await summaryOf(RUN, deps);
    expect(s.failed).toBe(1);
    expect((await repos.knowledgeDocs.get('d1'))?.syncError).toBe(GENERIC_FAILURE_MESSAGE);
    expect(logs.join('\n')).toContain('GEMINI_PROJECT_ID が未設定です');
  });

  it('1 件の失敗で止まらず、残りを処理する', async () => {
    let n = 0;
    const { deps } = setup({
      docs: [doc('d1'), doc('d2')],
      upsert: async () => {
        if (n++ === 0) throw new Error('boom');
        return { status: 'indexed', embedding: 'created' };
      },
    });
    expect(await summaryOf(RUN, deps)).toMatchObject({ failed: 1, embedded: 1 });
  });

  it('進捗（N/M docId 結果）と件数の内訳を log に出す', async () => {
    const { deps, logs } = setup({ docs: [doc('d1'), doc('d2')] });
    await summaryOf(RUN, deps);
    expect(logs).toContain('[reindex] 1/2 d1 created');
    expect(logs).toContain('[reindex] 2/2 d2 created');
    expect(logs[logs.length - 1]).toMatch(/embedded\(created\): 2, reused: 0, bm25Only\(none\): 0, accepted: 0, missingBody: 0, failed: 0/);
  });
});

describe('runReindex: 429 の再試行', () => {
  const rateLimited = (kind: 'rate_limit' | 'quota') => () =>
    new KnowledgeSearchError('upsert', '埋め込みの作成に失敗しました', { cause: new EmbeddingError(kind, '429') });

  it.each([['rate_limit'], ['quota']] as const)('cause の kind が %s なら待って再試行し、成功すれば synced', async (kind) => {
    let n = 0;
    const { repos, deps, upsert, sleeps } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        if (n++ < 2) throw rateLimited(kind)();
        return { status: 'indexed', embedding: 'created' };
      },
    });
    const s = await summaryOf(RUN, deps);
    expect(s).toMatchObject({ embedded: 1, failed: 0 });
    expect(upsert).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10_000, 20_000]); // 既定: 10 秒 × 回数
    expect((await repos.knowledgeDocs.get('d1'))?.syncStatus).toBe('synced');
  });

  it('EmbeddingError そのものが投げられても再試行する。待ち時間は注入できる', async () => {
    let n = 0;
    const { deps, sleeps } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        if (n++ < 1) throw new EmbeddingError('rate_limit', '429');
        return { status: 'indexed', embedding: 'reused' };
      },
      deps: { retryWaitMs: (attempt) => attempt },
    });
    expect(await summaryOf(RUN, deps)).toMatchObject({ reused: 1 });
    expect(sleeps).toEqual([1]);
  });

  it(`再試行は最大 ${MAX_RATE_LIMIT_RETRIES} 回。尽きたら failed（KnowledgeSearchError の文言）`, async () => {
    const { repos, deps, upsert, sleeps } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        throw rateLimited('rate_limit')();
      },
    });
    const s = await summaryOf(RUN, deps);
    expect(s.failed).toBe(1);
    expect(upsert).toHaveBeenCalledTimes(1 + MAX_RATE_LIMIT_RETRIES);
    expect(sleeps).toHaveLength(MAX_RATE_LIMIT_RETRIES);
    expect(await repos.knowledgeDocs.get('d1')).toMatchObject({ syncStatus: 'failed', syncError: '埋め込みの作成に失敗しました' });
  });

  it('kind が auth などなら再試行しない', async () => {
    const { deps, upsert, sleeps } = setup({
      docs: [doc('d1')],
      upsert: async () => {
        throw new KnowledgeSearchError('upsert', 'x', { cause: new EmbeddingError('auth', '401') });
      },
    });
    await summaryOf(RUN, deps);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });
});

describe('runReindex: --force', () => {
  it('指定すると upsert の前に search.removeBySource（revision が上がる経路）で消す。index.delete は使わない。無指定なら消さない', async () => {
    const order: string[] = [];
    const forced = setup({
      docs: [doc('d1')],
      upsert: async () => {
        order.push('upsert');
        return { status: 'indexed', embedding: 'created' };
      },
    });
    forced.removeBySource.mockImplementation(async (source) => {
      order.push(`remove:${source.key}`);
      return 1;
    });
    await summaryOf({ dryRun: false, force: true }, forced.deps);
    expect(order).toEqual([`remove:${keyOf('a1', 'd1')}`, 'upsert']);
    expect(forced.del).not.toHaveBeenCalled();

    const normal = setup({ docs: [doc('d1')] });
    await summaryOf(RUN, normal.deps);
    expect(normal.removeBySource).not.toHaveBeenCalled();
  });

  it('本文が無い文書は消さない', async () => {
    const { deps, removeBySource } = setup({ docs: [doc('d1')], bodies: {} });
    await summaryOf({ dryRun: false, force: true }, deps);
    expect(removeBySource).not.toHaveBeenCalled();
  });

  it('removeBySource が失敗したら upsert せず、その文書は failed にする（残りは続ける）', async () => {
    const { repos, deps, upsert, removeBySource } = setup({ docs: [doc('d1'), doc('d2')] });
    removeBySource.mockRejectedValueOnce(new Error('boom'));
    const s = await summaryOf({ dryRun: false, force: true }, deps);
    expect(s).toMatchObject({ failed: 1, embedded: 1 });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect((await repos.knowledgeDocs.get('d1'))?.syncStatus).toBe('failed');
  });
});

describe('runReindex: --area / --limit', () => {
  const docs = [doc('d1', 'a1'), doc('d2', 'a2'), doc('d3', 'a1'), doc('d4', 'a1')];

  it('--area はそのエリアだけ', async () => {
    const { deps, upsert } = setup({ docs });
    const s = await summaryOf({ dryRun: false, force: false, areaId: 'a1' }, deps);
    expect(s.total).toBe(3);
    expect(upsert.mock.calls.map(([e]) => e.docId).sort()).toEqual(['d1', 'd3', 'd4']);
  });

  it('--limit は一覧の先頭から N 件', async () => {
    const { repos, deps, upsert } = setup({ docs });
    const first = (await repos.knowledgeDocs.list()).slice(0, 2).map((d) => d.id);
    const s = await summaryOf({ dryRun: false, force: false, limit: 2 }, deps);
    expect(s.total).toBe(2);
    expect(upsert.mock.calls.map(([e]) => e.docId)).toEqual(first);
  });

  it('--area と --limit は組み合わせられる（絞ってから先頭 N 件）', async () => {
    const { deps, upsert } = setup({ docs });
    const s = await summaryOf({ dryRun: false, force: false, areaId: 'a1', limit: 1 }, deps);
    expect(s.total).toBe(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].areaId).toBe('a1');
  });
});

describe('runReindex: --dry-run', () => {
  const vec = (model: string, dims: number) => ({ model, dims, vector: [0.1] });

  it('update / upsert / delete を呼ばず、件数・文字数・トークン概算・不一致を報告する', async () => {
    const { repos, deps, upsert, removeBySource, update, del, logs } = setup({
      docs: [doc('d1'), doc('d2'), doc('d3'), doc('d4'), doc('d5')],
      bodies: { d1: 'あいう', d2: 'えお', d3: 'かきくけ', d4: 'さ' }, // d5 は本文なし
      index: [
        record('d1', vec('m-new', 768)), // 一致
        record('d2', vec('m-old', 768)), // モデル不一致
        record('d3', vec('m-new', 3072)), // 次元不一致
        record('d4'), // 埋め込みなし
        // d5 は索引なし
      ],
      deps: { embeddingModel: 'm-new', embeddingDimensions: 768 },
    });
    const before = JSON.stringify(repos.dump());
    const r = await runReindex({ dryRun: true, force: true }, deps);
    expect(r.dryRun).toBe(true);
    const report = (r as { report: DryRunReport }).report;
    expect(report).toEqual({
      total: 5,
      totalChars: 10,
      estimatedTokens: 10,
      missingBody: 1,
      modelMismatch: 2,
      notIndexed: 1,
      noVector: 1,
      embeddingModel: 'm-new',
      embeddingDimensions: 768,
    });
    expect(upsert).not.toHaveBeenCalled();
    expect(removeBySource).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(JSON.stringify(repos.dump())).toBe(before);
    const out = logs.join('\n');
    expect(out).toContain('概算');
    expect(out).toContain('モデル不一致（索引の埋め込みが現在の設定と異なる）: 2 件');
  });

  it('embeddingModel が未設定（EMBEDDING_PROVIDER=none）なら、モデル不一致は 0 件ではなく「判定できない」。索引未作成などは数える', async () => {
    const { deps, logs } = setup({
      docs: [doc('d1', 'a1'), doc('d2', 'a2'), doc('d3', 'a1')],
      index: [record('d1', vec('whatever', 1))],
    });
    const r = await runReindex({ dryRun: true, force: false, areaId: 'a1' }, deps);
    if (!r.dryRun) throw new Error('dry-run のはず');
    expect(r.report).toMatchObject({ total: 2, modelMismatch: null, notIndexed: 1, noVector: 0 });
    expect(logs.join('\n')).toContain('判定できない（EMBEDDING_PROVIDER=none）');
  });

  it('index を渡さない（hybrid 以外）と、索引の集計をしない。本文の集計は行う', async () => {
    const { deps, logs } = setup({ docs: [doc('d1'), doc('d2')], bodies: { d1: 'あいう' } });
    const r = await runReindex({ dryRun: true, force: false }, { ...deps, index: undefined, embeddingModel: 'm' });
    if (!r.dryRun) throw new Error('dry-run のはず');
    expect(r.report).toMatchObject({ total: 2, totalChars: 3, missingBody: 1, modelMismatch: null, notIndexed: null, noVector: null });
    expect(logs.join('\n')).toContain('索引の集計: 行いません');
  });
});
