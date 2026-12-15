import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setBlobStoreForTest, getBlobStore, getText } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { buildTextPath } from '@/lib/knowledge/paths';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';
import { GLOBAL_AREA_ID, renderDocText, type KnowledgeDoc } from './dataset';
import {
  THRESHOLDS,
  aggregate,
  cleanupDocs,
  distribution,
  parseQuestionsJson,
  quantile,
  runEval,
  scoreDistributions,
  scoreQuestion,
  seedDocs,
  selectQuestions,
  suggestMinScore,
  thresholdTable,
  type RunQuestion,
} from './runner';

// ---- 小さな固定データ（memory の検索は空白区切りの語の一致率を 0.1 刻みで返す） ----
const DOCS: KnowledgeDoc[] = [
  { docId: 'd1', areaId: 'A', title: 'opening hours', content: 'open 9am close 5pm' },
  { docId: 'd2', areaId: 'A', title: 'ticket price', content: 'adult 800 yen child 300 yen' },
  { docId: 'd3', areaId: GLOBAL_AREA_ID, title: 'stroller rental', content: 'free stroller rental at the desk' },
  { docId: 'd4', areaId: 'B', title: 'planetarium schedule', content: 'shows at 10 12 14' },
];
function question(id: string, text: string, areaId: string, expectedDocIds: string[], category: RunQuestion['category'] = 'hours'): RunQuestion {
  return { id, text, areaId, expectedDocIds, category };
}
const QUESTIONS: RunQuestion[] = [
  question('q1', 'opening hours', 'A', ['d1']), // 1.0 で 1 位
  question('q2', 'price yen', 'A', ['d2'], 'price'), // 1.0 で 1 位
  question('q3', 'stroller', 'A', ['d3'], 'paraphrase'), // _global の文書が当たる
  question('q4', 'schedule', 'B', ['d4'], 'rule'),
  question('q5', 'hours price', 'A', ['d2'], 'composite'), // d1 と d2 が 0.5 の同点 → d2 は 2 位
  question('q6', 'hours', 'B', ['d1'], 'composite'), // d1 は A のエリアなので B の検索には出ない → 不正解
  question('q7', 'ticket zebra', 'A', [], 'negative'), // d2 が 0.5 で返る
  question('q8', 'zebra', 'A', [], 'negative'), // 何も返らない
];

let blob: ReturnType<typeof createMemoryBlobStore>;
function newSearch(indexOnUpsert = true) {
  return createMemoryKnowledgeSearch([], { getBlobStore, indexOnUpsert });
}

beforeEach(() => {
  blob = createMemoryBlobStore();
  __setBlobStoreForTest(blob);
});
afterEach(() => {
  __setBlobStoreForTest(null);
});

// ---- 採点 ----

describe('scoreQuestion', () => {
  const hits = [{ docId: 'a', score: 0.9 }, { docId: 'b', score: 0.8 }, { docId: 'c', score: 0.7 }, { docId: 'd' }];
  const q = (expectedDocIds: string[]) => question('x', 't', 'A', expectedDocIds);

  it('hit@1 / hit@3 / 順位 / RR', () => {
    expect(scoreQuestion(q(['a']), hits)).toMatchObject({ rank: 1, hit1: true, hit3: true, rr: 1 });
    expect(scoreQuestion(q(['c']), hits)).toMatchObject({ rank: 3, hit1: false, hit3: true, rr: 1 / 3 });
    expect(scoreQuestion(q(['d']), hits)).toMatchObject({ rank: 4, hit1: false, hit3: false, rr: 0.25 });
    expect(scoreQuestion(q(['zz']), hits)).toMatchObject({ rank: null, hit1: false, hit3: false, rr: 0 });
  });

  it('正解が 2 件なら、いずれかの最良の順位を使う', () => {
    expect(scoreQuestion(q(['c', 'b']), hits)).toMatchObject({ rank: 2, hit1: false, hit3: true, rr: 0.5 });
  });

  it('上位 3 件のスコアの最大（4 位以下と score なしは除く）。無ければ null', () => {
    expect(scoreQuestion(q([]), hits).top3MaxScore).toBe(0.9);
    expect(scoreQuestion(q([]), [{ docId: 'a' }, { docId: 'b', score: 0.2 }, { docId: 'c' }, { docId: 'd', score: 0.99 }]).top3MaxScore).toBe(0.2);
    expect(scoreQuestion(q([]), [{ docId: 'a' }]).top3MaxScore).toBeNull();
    expect(scoreQuestion(q([]), []).top3MaxScore).toBeNull();
  });

  it('失敗は hits なし・不正解で、メッセージを残す', () => {
    expect(scoreQuestion(q(['a']), [], 'boom')).toMatchObject({ rank: null, hit3: false, rr: 0, error: 'boom' });
  });
});

describe('分位点', () => {
  it('線形補間で p10 / p25 / p50 / p75 / p90 を出す', () => {
    const d = distribution([1, 0.75, 0.5, 0.25, 0]);
    expect(d).toMatchObject({ count: 5, min: 0, max: 1 });
    expect(d?.p10).toBeCloseTo(0.1);
    expect(d?.p25).toBeCloseTo(0.25);
    expect(d?.p50).toBeCloseTo(0.5);
    expect(d?.p75).toBeCloseTo(0.75);
    expect(d?.p90).toBeCloseTo(0.9);
  });
  it('1 件はその値、空は null', () => {
    expect(quantile([0.4], 0.9)).toBe(0.4);
    expect(distribution([])).toBeNull();
    expect(distribution([0.4])).toMatchObject({ count: 1, p10: 0.4, p90: 0.4 });
  });
});

// 足切りの表の手計算用（P: 正解あり、N: 該当なし）
const P1 = scoreQuestion(question('p1', 't', 'A', ['a']), [{ docId: 'a', score: 0.9 }, { docId: 'x', score: 0.4 }]);
const P2 = scoreQuestion(question('p2', 't', 'A', ['b']), [{ docId: 'x', score: 0.6 }, { docId: 'b', score: 0.5 }]);
const P3 = scoreQuestion(question('p3', 't', 'A', ['c']), [{ docId: 'c' }]); // score なし
const P4 = scoreQuestion(question('p4', 't', 'A', ['d']), []);
const N1 = scoreQuestion(question('n1', 't', 'A', [], 'negative'), [{ docId: 'x', score: 0.3 }, { docId: 'y', score: 0.2 }]);
const N2 = scoreQuestion(question('n2', 't', 'A', [], 'negative'), []);
const N3 = scoreQuestion(question('n3', 't', 'A', [], 'negative'), [{ docId: 'z', score: 0.7 }]);
const RESULTS = [P1, P2, P3, P4, N1, N2, N3];

describe('scoreDistributions', () => {
  it('正解 / 不正解（negative の hits を含む）に分け、score なしは別に数える', () => {
    const s = scoreDistributions(RESULTS);
    expect(s.correct).toMatchObject({ count: 2, min: 0.5, max: 0.9 });
    expect(s.undefinedCorrect).toBe(1);
    expect(s.incorrect).toMatchObject({ count: 5, min: 0.2, max: 0.7 }); // 0.4, 0.6, 0.3, 0.2, 0.7
    expect(s.undefinedIncorrect).toBe(0);
    expect(s.negativeTop3Max).toMatchObject({ count: 2, min: 0.3, max: 0.7 }); // N1 と N3
  });
});

describe('thresholdTable', () => {
  const table = thresholdTable(RESULTS, [0, 0.5, 0.55, 0.95]);
  // 残存率の分母は、上位 3 件に score のある正解が入っている質問（P1, P2 の 2 件。P3 は score なし、P4 は空）
  it('足切りなし: 残存率 2/2、hit@3 3/4（P3 は score なしで常に残る）、negative で何も返さない率 1/3', () => {
    expect(table[0]).toEqual({ minScore: 0, retention: 1, hit3: 0.75, negativeEmpty: 1 / 3 });
  });
  it('0.5: b (0.5) はまだ残る。N1 は 0.3 と 0.2 が落ちて空になる', () => {
    expect(table[1]).toEqual({ minScore: 0.5, retention: 1, hit3: 0.75, negativeEmpty: 2 / 3 });
  });
  it('0.55: P2 の正解 b (0.5) が落ちる。score なしの P3 は hit@3 では常に残る', () => {
    expect(table[2]).toEqual({ minScore: 0.55, retention: 0.5, hit3: 0.5, negativeEmpty: 2 / 3 });
  });
  it('0.95: 残存率は 0。hit@3 に残るのは score なしの P3 だけ。negative は全部空', () => {
    expect(table[3]).toEqual({ minScore: 0.95, retention: 0, hit3: 0.25, negativeEmpty: 1 });
  });
  it('chat と同じ順序: 上位 3 件を取ってから足切りする。正解が 4 位なら足切りしても繰り上がらず、残存率にも入らない', () => {
    const r = scoreQuestion(question('p', 't', 'A', ['e']), [
      { docId: 'a', score: 0.2 }, { docId: 'b', score: 0.2 }, { docId: 'c', score: 0.2 }, { docId: 'e', score: 0.8 },
    ]);
    const [t0, t5] = thresholdTable([r], [0, 0.5]);
    expect(t0).toMatchObject({ retention: null, hit3: 0 });
    expect(t5).toMatchObject({ retention: null, hit3: 0 });
    // 上位 3 件の中の正解が足切りで落ちるのは、そのまま数える
    const inTop3 = scoreQuestion(question('p', 't', 'A', ['c']), [
      { docId: 'a', score: 0.9 }, { docId: 'b', score: 0.8 }, { docId: 'c', score: 0.3 }, { docId: 'd', score: 0.2 },
    ]);
    expect(thresholdTable([inTop3], [0, 0.5])).toEqual([
      { minScore: 0, retention: 1, hit3: 1, negativeEmpty: null },
      { minScore: 0.5, retention: 0, hit3: 0, negativeEmpty: null },
    ]);
  });
  it('negative は上位 3 件だけを見る（4 位以下の高い score では「何か返した」にならない）', () => {
    const n = scoreQuestion(question('n', 't', 'A', [], 'negative'), [
      { docId: 'a', score: 0.1 }, { docId: 'b', score: 0.1 }, { docId: 'c', score: 0.1 }, { docId: 'd', score: 0.9 },
    ]);
    expect(thresholdTable([n], [0.5])[0].negativeEmpty).toBe(1);
  });
  it('既定は 0.00〜1.00 の 0.05 刻み（21 行）', () => {
    expect(THRESHOLDS).toHaveLength(21);
    expect(THRESHOLDS[0]).toBe(0);
    expect(THRESHOLDS[1]).toBe(0.05);
    expect(THRESHOLDS[7]).toBe(0.35);
    expect(THRESHOLDS[20]).toBe(1);
  });
  it('検索が失敗した negative は分母から外す。正解のある質問は hit@3 の分母に残る', () => {
    const failedNeg = scoreQuestion(question('n', 't', 'A', [], 'negative'), [], 'boom');
    const failedPos = scoreQuestion(question('p', 't', 'A', ['a']), [], 'boom');
    const [row] = thresholdTable([failedNeg, failedPos, N2], [0]);
    expect(row).toEqual({ minScore: 0, retention: null, hit3: 0, negativeEmpty: 1 });
  });
  it('分母が 0 なら null', () => {
    expect(thresholdTable([], [0])[0]).toEqual({ minScore: 0, retention: null, hit3: null, negativeEmpty: null });
  });
});

describe('suggestMinScore', () => {
  it('残存率が足切りなしの 95% 以上を保つ最大の最小スコア', () => {
    const s = suggestMinScore(thresholdTable(RESULTS));
    expect(s).toMatchObject({ minScore: 0.5, retention: 1, hit3: 0.75, negativeEmpty: 2 / 3 });
  });
  it('残存率が 0 / 空なら null', () => {
    expect(suggestMinScore([])).toBeNull();
    expect(suggestMinScore(thresholdTable([P4], [0, 0.5]))).toBeNull();
  });
  it('正解のヒットに score が 1 件も無いときは null（undefined は全閾値で残るので 1.00 にしない）', () => {
    const noScore = [
      scoreQuestion(question('a', 't', 'A', ['a']), [{ docId: 'a' }, { docId: 'x' }]),
      scoreQuestion(question('b', 't', 'A', ['b']), [{ docId: 'x' }, { docId: 'b' }]),
      scoreQuestion(question('n', 't', 'A', [], 'negative'), [{ docId: 'x' }]),
    ];
    expect(suggestMinScore(thresholdTable(noScore))).toBeNull();
    const agg = aggregate(noScore);
    expect(agg.suggestedMinScore).toBeNull();
    expect(agg.retentionBase).toBe(0);
    expect(agg.scores.correct).toBeNull();
  });
  it('一部の質問だけ score が無いときは、score のある質問だけで目安を出す', () => {
    const mixed = [
      scoreQuestion(question('a', 't', 'A', ['a']), [{ docId: 'a', score: 0.7 }]),
      scoreQuestion(question('b', 't', 'A', ['b']), [{ docId: 'b' }]),
    ];
    const agg = aggregate(mixed);
    expect(agg.retentionBase).toBe(1);
    expect(agg.suggestedMinScore).toMatchObject({ minScore: 0.7, retention: 1 });
  });
});

describe('aggregate', () => {
  it('全体は negative を除き、種類別は正解のある種類だけ。negative は別に数える', () => {
    const results = [
      scoreQuestion(question('a', 't', 'A', ['d1'], 'hours'), [{ docId: 'd1', score: 1 }]),
      scoreQuestion(question('b', 't', 'A', ['d2'], 'hours'), [{ docId: 'x', score: 1 }, { docId: 'd2', score: 0.5 }]),
      scoreQuestion(question('c', 't', 'A', ['d3'], 'price'), [{ docId: 'x' }]),
      scoreQuestion(question('d', 't', 'A', [], 'negative'), [{ docId: 'x', score: 0.4 }]),
    ];
    const agg = aggregate(results);
    expect(agg.questionCount).toBe(4);
    expect(agg.overall).toMatchObject({ count: 3, errors: 0 });
    expect(agg.overall.hit1).toBeCloseTo(1 / 3);
    expect(agg.overall.hit3).toBeCloseTo(2 / 3);
    expect(agg.overall.mrr).toBeCloseTo((1 + 0.5 + 0) / 3);
    expect(agg.byCategory.map((c) => c.category)).toEqual(['hours', 'price']);
    expect(agg.byCategory[0].metrics).toMatchObject({ count: 2, hit1: 0.5, hit3: 1, mrr: 0.75 });
    expect(agg.byCategory[1].metrics).toMatchObject({ count: 1, hit3: 0 });
    expect(agg.negative).toEqual({ count: 1, errors: 0, returnedAny: 1 });
    expect(agg.thresholds).toHaveLength(21);
  });
});

// ---- 質問の選択・読み込み ----

describe('selectQuestions', () => {
  const qs = ['a', 'a', 'b', 'b', 'c', 'a'].map((category, i) => ({ id: i, category }));
  it('種類を順に回して均等に抜き、元の並びで返す', () => {
    expect(selectQuestions(qs, 3).map((x) => x.id)).toEqual([0, 2, 4]);
    expect(selectQuestions(qs, 4).map((x) => x.id)).toEqual([0, 1, 2, 4]);
  });
  it('all または質問数以上なら全件', () => {
    expect(selectQuestions(qs, 'all')).toHaveLength(6);
    expect(selectQuestions(qs, 99)).toHaveLength(6);
  });
});

describe('parseQuestionsJson', () => {
  it('text / areaId / expectedDocIds を読み、id と category を補う', () => {
    const qs = parseQuestionsJson(
      JSON.stringify([
        { text: 'a', areaId: 'A', expectedDocIds: ['d1'] },
        { text: 'b', expectedDocIds: [] },
        { text: 'c', areaId: 'A', expectedDocIds: ['d1', 'd2'], category: 'price', id: 'custom' },
      ]),
    );
    expect(qs).toEqual([
      { id: 'r01', text: 'a', areaId: 'A', expectedDocIds: ['d1'], category: 'other' },
      { id: 'r02', text: 'b', expectedDocIds: [], category: 'negative' },
      { id: 'custom', text: 'c', areaId: 'A', expectedDocIds: ['d1', 'd2'], category: 'price' },
    ]);
  });

  it.each([
    ['{', /解釈できません/],
    ['[]', /1 件以上/],
    ['[1]', /オブジェクト/],
    ['[{"text":"","expectedDocIds":[]}]', /text/],
    ['[{"text":"a"}]', /expectedDocIds/],
    ['[{"text":"a","expectedDocIds":[1]}]', /expectedDocIds/],
    ['[{"text":"a","expectedDocIds":["x","x"]}]', /重複/],
    ['[{"text":"a","expectedDocIds":["x"],"category":"zzz"}]', /category/],
    ['[{"text":"a","expectedDocIds":[],"category":"price"}]', /negative/],
    ['[{"text":"a","expectedDocIds":["x"],"category":"negative"}]', /negative/],
    ['[{"text":"a","areaId":"","expectedDocIds":["x"]}]', /areaId/],
    ['[{"text":"a","expectedDocIds":["x"],"id":"i"},{"text":"b","expectedDocIds":["x"],"id":"i"}]', /id "i"/],
  ])('不正な JSON は throw: %s', (raw, message) => {
    expect(() => parseQuestionsJson(raw)).toThrow(message);
  });
});

// ---- seed ----

describe('seedDocs', () => {
  const noSleep = async () => undefined;

  it('各文書を `${title}\\n\\n${content}\\n` で knowledge/{areaId}/{docId}.txt に書き、upsert する', async () => {
    const search = newSearch(true);
    const upsert = vi.spyOn(search, 'upsert');
    const report = await seedDocs({ search, blob, sleep: noSleep }, DOCS);
    expect(report).toEqual({ docCount: 4, indexed: 4, accepted: 0, waitedMs: 0 });
    expect(upsert).toHaveBeenCalledTimes(4);
    expect(upsert).toHaveBeenCalledWith({ docId: 'd3', areaId: GLOBAL_AREA_ID, source: { key: 'knowledge/_global/d3.txt' } });
    for (const doc of DOCS) {
      expect(await getText(blob, buildTextPath(doc.areaId, doc.docId))).toBe(renderDocText(doc));
    }
    expect(await getText(blob, 'knowledge/A/d1.txt')).toBe('opening hours\n\nopen 9am close 5pm\n');
    expect(search.dump().map((d) => d.docId)).toEqual(['d1', 'd2', 'd3', 'd4']);
  });

  it('accepted のときは findIndexed で全件が揃うまで待つ', async () => {
    const search = newSearch(false);
    let polls = 0;
    const sleep = async () => {
      polls += 1;
      if (polls === 2) for (const d of DOCS) search.markIndexed(buildTextPath(d.areaId, d.docId));
    };
    const report = await seedDocs({ search, blob, sleep }, DOCS, { pollMs: 1000, waitMs: 10_000 });
    expect(report).toEqual({ docCount: 4, indexed: 0, accepted: 4, waitedMs: 2000 });
  });

  it('待っても揃わなければ、未反映の件数を添えて throw する', async () => {
    const search = newSearch(false);
    const sleep = vi.fn(async () => undefined);
    await expect(seedDocs({ search, blob, sleep }, DOCS, { pollMs: 1000, waitMs: 3000 })).rejects.toThrow(/未反映 4 \/ 4/);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('cleanupDocs は索引と BlobStore から消す', async () => {
    const search = newSearch(true);
    await seedDocs({ search, blob, sleep: noSleep }, DOCS);
    expect(await cleanupDocs({ search, blob }, DOCS)).toBe(0);
    expect(search.dump()).toEqual([]);
    expect(await blob.exists('knowledge/A/d1.txt')).toBe(false);
  });
});

// ---- 実行 ----

describe('runEval: seed あり', () => {
  it('seed して質問を流し、採点と集計をする（hit@1 4/6、hit@3 5/6、MRR 0.75）', async () => {
    const search = newSearch(true);
    const searchSpy = vi.spyOn(search, 'search');
    const result = await runEval({ real: false, limit: 'all' }, { search, blob: getBlobStore(), docs: DOCS, questions: QUESTIONS });

    expect(result.seed).toMatchObject({ docCount: 4, indexed: 4 });
    expect(searchSpy).toHaveBeenCalledTimes(8);
    expect(searchSpy).toHaveBeenCalledWith({ text: 'opening hours', areaId: 'A', limit: 10 });

    const byId = Object.fromEntries(result.results.map((r) => [r.id, r]));
    expect(byId.q1).toMatchObject({ rank: 1, hit1: true });
    expect(byId.q3).toMatchObject({ rank: 1, hit1: true }); // _global の文書
    expect(byId.q5).toMatchObject({ rank: 2, hit1: false, hit3: true, rr: 0.5 });
    expect(byId.q6).toMatchObject({ rank: null, hit3: false });
    expect(byId.q7.top3MaxScore).toBe(0.5);
    expect(byId.q8.hits).toEqual([]);

    const agg = result.aggregate;
    expect(agg.overall.count).toBe(6);
    expect(agg.overall.hit1).toBeCloseTo(4 / 6);
    expect(agg.overall.hit3).toBeCloseTo(5 / 6);
    expect(agg.overall.mrr).toBeCloseTo(0.75);
    expect(agg.negative).toEqual({ count: 2, errors: 0, returnedAny: 1 });
    // 足切りなし: 上位 3 件に正解が入るのは 5/6（残存率は、その 5 件が足切りなしで全部残るので 1）、negative で何も返さないのは q8 の 1/2。0.55 では q7 の 0.5 が落ちる
    expect(agg.thresholds[0]).toMatchObject({ minScore: 0, retention: 1, negativeEmpty: 0.5 });
    expect(agg.thresholds[0].hit3).toBeCloseTo(5 / 6);
    expect(agg.retentionBase).toBe(5);
    expect(agg.thresholds.find((t) => t.minScore === 0.55)?.negativeEmpty).toBe(1);
  });

  it('終わったら索引と BlobStore の合成データを消す（cleanup: false なら残す）', async () => {
    const search = newSearch(true);
    const r = await runEval({ real: false, limit: 'all' }, { search, blob, docs: DOCS, questions: QUESTIONS });
    expect(r.cleanupFailures).toBe(0);
    expect(search.dump()).toEqual([]);
    expect(await blob.exists('knowledge/A/d1.txt')).toBe(false);

    const search2 = newSearch(true);
    await runEval({ real: false, limit: 'all', cleanup: false }, { search: search2, blob, docs: DOCS, questions: QUESTIONS });
    expect(search2.dump()).toHaveLength(4);
    expect(await blob.exists('knowledge/A/d1.txt')).toBe(true);
  });

  it('途中で失敗しても後片付けをして、元の例外を投げる', async () => {
    const search = newSearch(true);
    vi.spyOn(search, 'upsert').mockImplementationOnce(async () => ({ status: 'indexed' })).mockRejectedValueOnce(new Error('upsert failed'));
    await expect(runEval({ real: false, limit: 'all' }, { search, blob, docs: DOCS, questions: QUESTIONS })).rejects.toThrow('upsert failed');
    expect(await blob.exists('knowledge/A/d1.txt')).toBe(false);
  });

  it('--limit で質問を絞る', async () => {
    const r = await runEval({ real: false, limit: 3 }, { search: newSearch(true), blob, docs: DOCS, questions: QUESTIONS });
    expect(r.results).toHaveLength(3);
    expect(r.totalQuestions).toBe(8);
  });

  it('search が失敗した質問は不正解として数え、メッセージを残す', async () => {
    const search = newSearch(true);
    search.failNext('search', 'vertex down');
    const r = await runEval({ real: false, limit: 'all' }, { search, blob, docs: DOCS, questions: QUESTIONS });
    expect(r.results[0]).toMatchObject({ id: 'q1', error: 'vertex down', rank: null, hit3: false });
    expect(r.aggregate.overall.errors).toBe(1);
    expect(r.aggregate.overall.hit3).toBeCloseTo(4 / 6);
  });

  it('blob と docs が無ければ throw する', async () => {
    await expect(runEval({ real: false, limit: 'all' }, { search: newSearch(true), questions: QUESTIONS })).rejects.toThrow(/blob と docs/);
  });
});

describe('runEval: --real', () => {
  it('seed も後片付けもせず、既存の索引に質問を流す', async () => {
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'A', sourceKey: 'k1', score: 0.8 },
      { docId: 'd2', areaId: 'A', sourceKey: 'k2', score: 0.6 },
    ]);
    const upsert = vi.spyOn(search, 'upsert');
    const remove = vi.spyOn(search, 'removeBySource');
    const questions: RunQuestion[] = [
      { id: 'r1', text: 'x', areaId: 'A', expectedDocIds: ['d2'], category: 'other' },
      { id: 'r2', text: 'y', expectedDocIds: [], category: 'negative' },
    ];
    const r = await runEval({ real: true, limit: 'all' }, { search, questions });
    expect(upsert).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(r.seed).toBeNull();
    expect(r.results[0]).toMatchObject({ rank: 2, hit3: true, rr: 0.5 });
    expect(r.results[1]).toMatchObject({ areaId: null, top3MaxScore: 0.8 });
    expect(r.aggregate.byCategory.map((c) => c.category)).toEqual(['other']);
    expect(search.dump()).toHaveLength(2);
  });
});
