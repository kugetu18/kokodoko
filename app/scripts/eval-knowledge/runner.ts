// 本体。依存（検索・BlobStore・文書・質問）は引数で受け取る。LLM は使わず、KnowledgeSearch を直接呼ぶ。
//  - seed: 各文書を BlobStore（knowledge/{areaId}/{docId}.txt）に書き、search.upsert() で索引に入れる。
//  - 採点: 各質問を search.search({ text, areaId, limit: 10 }) に流し、hit@1 / hit@3 / MRR / negative の上位 3 件のスコア最大を記録する。
//  - 集計: 全体と種類別、スコアの分布（正解 / 不正解の分位点）、最小スコア（足切り）を 0.05 刻みで動かした表。
//    足切りの表と目安は chat と同じ順序（上位 CHAT_PAGE_SIZE 件を取ってから足切り）で計算する。
import type { BlobStore } from '@/lib/blob/types';
import { buildTextPath } from '@/lib/knowledge/paths';
import type { KnowledgeHit, KnowledgeSearch } from '@/lib/search/types';
import { CATEGORIES, renderDocText, type Category, type KnowledgeDoc } from './dataset';

export const HIT_LIMIT = 10;
/** chat が検索から受け取る件数（src/lib/chat/knowledge.ts の KNOWLEDGE_PAGE_SIZE と同じ値）。足切りはこの件数を取ったあとにかかる。 */
export const CHAT_PAGE_SIZE = 3;
export const QUANTILES = [0.1, 0.25, 0.5, 0.75, 0.9] as const;
/** 足切り（最小スコア）の表の刻み。0.00〜1.00 を 0.05 刻み。 */
export const THRESHOLDS: readonly number[] = Array.from({ length: 21 }, (_, i) => Math.round(i * 5) / 100);
/** 非同期の取り込みを待つ時間の既定（ミリ秒）と確認の間隔。 */
export const DEFAULT_WAIT_INDEXED_MS = 120_000;
export const POLL_INTERVAL_MS = 2_000;
/** 足切りの目安に使う残存率の下限（足切りなしの残存率に対する割合）。 */
export const SUGGEST_RETENTION_RATIO = 0.95;

/** 質問の種類。--real の質問で category を省略した「該当なしでない質問」は 'other'。 */
export type QuestionCategory = Category | 'other';
export const REPORT_CATEGORIES: readonly QuestionCategory[] = [...CATEGORIES, 'other'];

export interface RunQuestion {
  id: string;
  text: string;
  /** 省略すると全エリアが対象（管理画面の確認用チャットと同じ）。 */
  areaId?: string;
  /** 正解の文書。空なら「該当なし」。 */
  expectedDocIds: string[];
  category: QuestionCategory;
}

export interface QuestionResult {
  id: string;
  text: string;
  areaId: string | null;
  category: QuestionCategory;
  expectedDocIds: string[];
  /** 検索の結果（順位の順）。 */
  hits: KnowledgeHit[];
  /** 正解の文書の最良の順位（1 始まり）。見つからない・negative は null。 */
  rank: number | null;
  hit1: boolean;
  hit3: boolean;
  /** 1 / rank。見つからない・negative は 0。 */
  rr: number;
  /** 上位 3 件のうち、スコアのあるものの最大。無ければ null。 */
  top3MaxScore: number | null;
  /** search が失敗したときのメッセージ（その質問は不正解として数える）。 */
  error: string | null;
}

// ---- 採点（純関数） ----

export function isNegative(q: { expectedDocIds: readonly string[] }): boolean {
  return q.expectedDocIds.length === 0;
}

export function scoreQuestion(q: RunQuestion, hits: KnowledgeHit[], error: string | null = null): QuestionResult {
  const expected = new Set(q.expectedDocIds);
  const index = hits.findIndex((h) => expected.has(h.docId));
  const rank = index >= 0 ? index + 1 : null;
  const top3Scores = hits.slice(0, CHAT_PAGE_SIZE).flatMap((h) => (typeof h.score === 'number' ? [h.score] : []));
  return {
    id: q.id,
    text: q.text,
    areaId: q.areaId ?? null,
    category: q.category,
    expectedDocIds: [...q.expectedDocIds],
    hits,
    rank,
    hit1: rank === 1,
    hit3: rank !== null && rank <= CHAT_PAGE_SIZE,
    rr: rank === null ? 0 : 1 / rank,
    top3MaxScore: top3Scores.length > 0 ? Math.max(...top3Scores) : null,
    error,
  };
}

/** 線形補間の分位点。sorted は昇順で空でないこと。 */
export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new Error('quantile: 空の配列');
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface Distribution {
  count: number;
  min: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
}

export function distribution(values: readonly number[]): Distribution | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const [p10, p25, p50, p75, p90] = QUANTILES.map((p) => quantile(sorted, p));
  return { count: sorted.length, min: sorted[0], p10, p25, p50, p75, p90, max: sorted[sorted.length - 1] };
}

export interface ScoreDistributions {
  /** 正解の文書の score（hits の中の正解。negative は正解が無いので入らない）。 */
  correct: Distribution | null;
  /** 正解でない文書の score（negative の hits を含む）。 */
  incorrect: Distribution | null;
  /** score が undefined のヒット数（分布には入らない）。 */
  undefinedCorrect: number;
  undefinedIncorrect: number;
  /** negative の top3MaxScore の分布（score のある質問だけ）。 */
  negativeTop3Max: Distribution | null;
}

export function scoreDistributions(results: readonly QuestionResult[]): ScoreDistributions {
  const correct: number[] = [];
  const incorrect: number[] = [];
  let undefinedCorrect = 0;
  let undefinedIncorrect = 0;
  const negTop3: number[] = [];
  for (const r of results) {
    const expected = new Set(r.expectedDocIds);
    for (const h of r.hits) {
      const isCorrect = expected.has(h.docId);
      if (typeof h.score !== 'number') {
        if (isCorrect) undefinedCorrect += 1;
        else undefinedIncorrect += 1;
      } else if (isCorrect) correct.push(h.score);
      else incorrect.push(h.score);
    }
    if (isNegative(r) && r.top3MaxScore !== null) negTop3.push(r.top3MaxScore);
  }
  return {
    correct: distribution(correct),
    incorrect: distribution(incorrect),
    undefinedCorrect,
    undefinedIncorrect,
    negativeTop3Max: distribution(negTop3),
  };
}

export interface ThresholdRow {
  minScore: number;
  /**
   * 正解の残存率（質問単位）。chat と同じ順序で、上位 3 件の中だけで数える。
   * 分母: 上位 3 件に score のある正解が入っている質問（score が無いと足切りの影響を測れないので除く）。
   * 分子: そのうち、足切り（score >= minScore）のあとも正解が残る質問。分母が 0 なら null。
   */
  retention: number | null;
  /** 足切り後の hit@3: 上位 3 件を足切りしたあとに正解が残る質問 / 正解のある質問（検索の失敗は分母に入れて不正解）。 */
  hit3: number | null;
  /** negative で、上位 3 件を足切りしたあとに何も返さない質問 / negative の質問。 */
  negativeEmpty: number | null;
}

/** 上位 CHAT_PAGE_SIZE 件のうち正解のヒット。 */
function topExpected(r: QuestionResult): KnowledgeHit[] {
  const expected = new Set(r.expectedDocIds);
  return r.hits.slice(0, CHAT_PAGE_SIZE).filter((h) => expected.has(h.docId));
}

/** 残存率の分母（上位 3 件に score のある正解が入っている質問）の数。 */
export function retentionBase(results: readonly QuestionResult[]): number {
  return results.filter((r) => !isNegative(r) && topExpected(r).some((h) => typeof h.score === 'number')).length;
}

/**
 * 最小スコアの表。chat と同じ順序（検索の上位 CHAT_PAGE_SIZE 件を取ってから足切り）で数える。4 位以下は足切りの前に捨てられるので、
 * 正解が 4 位以下なら足切りで繰り上がらない。score が undefined のヒットは足切りでは落とせないので、hit3 と negativeEmpty では常に通るものとして数える
 * （残存率には入れない）。search が失敗した質問は、正解のある質問では不正解として hit3 の分母に入れ、negative では分母から外す。
 */
export function thresholdTable(results: readonly QuestionResult[], thresholds: readonly number[] = THRESHOLDS): ThresholdRow[] {
  const positives = results.filter((r) => !isNegative(r));
  const negatives = results.filter((r) => isNegative(r) && r.error === null);
  const passes = (h: KnowledgeHit, t: number) => typeof h.score !== 'number' || h.score >= t;
  const base = retentionBase(results);
  return thresholds.map((minScore) => {
    let retained = 0;
    let hit3 = 0;
    for (const r of positives) {
      const kept = topExpected(r).filter((h) => passes(h, minScore));
      if (kept.length > 0) hit3 += 1;
      if (kept.some((h) => typeof h.score === 'number')) retained += 1;
    }
    const empty = negatives.filter((r) => !r.hits.slice(0, CHAT_PAGE_SIZE).some((h) => passes(h, minScore))).length;
    return {
      minScore,
      retention: base > 0 ? retained / base : null,
      hit3: positives.length > 0 ? hit3 / positives.length : null,
      negativeEmpty: negatives.length > 0 ? empty / negatives.length : null,
    };
  });
}

/**
 * 最小スコアの目安: 残存率が「足切りなしの残存率 × SUGGEST_RETENTION_RATIO」以上を保つ最大の値。
 * 表が空・残存率が計算できないとき（上位 3 件に score のある正解が無いときを含む）は null。
 */
export function suggestMinScore(table: readonly ThresholdRow[]): ThresholdRow | null {
  const base = table[0]?.retention;
  if (base === null || base === undefined || base === 0) return null;
  let best: ThresholdRow | null = null;
  for (const row of table) {
    if (row.retention !== null && row.retention >= base * SUGGEST_RETENTION_RATIO) best = row;
  }
  return best;
}

export interface RankingMetrics {
  /** 正解のある質問の数。 */
  count: number;
  errors: number;
  hit1: number | null;
  hit3: number | null;
  mrr: number | null;
}

export function rankingMetrics(results: readonly QuestionResult[]): RankingMetrics {
  const positives = results.filter((r) => !isNegative(r));
  const n = positives.length;
  const rate = (f: (r: QuestionResult) => number) => (n > 0 ? positives.reduce((s, r) => s + f(r), 0) / n : null);
  return {
    count: n,
    errors: positives.filter((r) => r.error !== null).length,
    hit1: rate((r) => (r.hit1 ? 1 : 0)),
    hit3: rate((r) => (r.hit3 ? 1 : 0)),
    mrr: rate((r) => r.rr),
  };
}

export interface NegativeMetrics {
  count: number;
  errors: number;
  /** 何かを返した質問の数（足切りなし）。 */
  returnedAny: number;
}

export interface Aggregate {
  questionCount: number;
  /** 正解のある質問の全体（negative を除く）。 */
  overall: RankingMetrics;
  byCategory: Array<{ category: QuestionCategory; metrics: RankingMetrics }>;
  negative: NegativeMetrics;
  scores: ScoreDistributions;
  thresholds: ThresholdRow[];
  /** 残存率の分母（上位 3 件に score のある正解が入っている質問の数）。0 なら目安は出せない。 */
  retentionBase: number;
  suggestedMinScore: ThresholdRow | null;
}

export function aggregate(results: readonly QuestionResult[]): Aggregate {
  const byCategory = REPORT_CATEGORIES.flatMap((category) => {
    if (category === 'negative') return [];
    const subset = results.filter((r) => r.category === category && !isNegative(r));
    return subset.length > 0 ? [{ category, metrics: rankingMetrics(subset) }] : [];
  });
  const negatives = results.filter(isNegative);
  const thresholds = thresholdTable(results);
  return {
    questionCount: results.length,
    overall: rankingMetrics(results),
    byCategory,
    negative: {
      count: negatives.length,
      errors: negatives.filter((r) => r.error !== null).length,
      returnedAny: negatives.filter((r) => r.hits.length > 0).length,
    },
    scores: scoreDistributions(results),
    thresholds,
    retentionBase: retentionBase(results),
    suggestedMinScore: suggestMinScore(thresholds),
  };
}

// ---- 質問の選択・読み込み ----

/**
 * 質問を limit 件に絞る。種類ごとに均等に（種類を順に回して 1 件ずつ）抜き、元の並びで返す。
 * 'all' または limit が質問数以上なら全件。
 */
export function selectQuestions<T extends { category: string }>(questions: readonly T[], limit: number | 'all'): T[] {
  if (limit === 'all' || limit >= questions.length) return [...questions];
  const queues = new Map<string, number[]>();
  questions.forEach((q, i) => {
    const list = queues.get(q.category) ?? [];
    list.push(i);
    queues.set(q.category, list);
  });
  const picked = new Set<number>();
  const lists = [...queues.values()];
  while (picked.size < limit) {
    let progressed = false;
    for (const list of lists) {
      const next = list.shift();
      if (next === undefined) continue;
      picked.add(next);
      progressed = true;
      if (picked.size >= limit) break;
    }
    if (!progressed) break;
  }
  return questions.filter((_, i) => picked.has(i));
}

/** --real の質問の JSON（[{ text, areaId?, expectedDocIds, category?, id? }, ...]）を検証して RunQuestion にする。 */
export function parseQuestionsJson(raw: string): RunQuestion[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`質問の JSON を解釈できません: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(data) || data.length === 0) throw new Error('質問の JSON は 1 件以上の配列にしてください');
  const ids = new Set<string>();
  return data.map((item: unknown, i): RunQuestion => {
    const where = `質問 [${i}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${where}: オブジェクトにしてください`);
    const o = item as Record<string, unknown>;
    if (typeof o.text !== 'string' || o.text.trim() === '') throw new Error(`${where}: text は空でない文字列にしてください`);
    if (o.areaId !== undefined && (typeof o.areaId !== 'string' || o.areaId.trim() === '')) {
      throw new Error(`${where}: areaId は空でない文字列にしてください`);
    }
    if (!Array.isArray(o.expectedDocIds) || !o.expectedDocIds.every((d) => typeof d === 'string' && d !== '')) {
      throw new Error(`${where}: expectedDocIds は文書 ID の配列にしてください（該当なしは空の配列）`);
    }
    const expectedDocIds = o.expectedDocIds as string[];
    if (new Set(expectedDocIds).size !== expectedDocIds.length) throw new Error(`${where}: expectedDocIds が重複しています`);
    let category: QuestionCategory;
    if (o.category === undefined) {
      category = expectedDocIds.length === 0 ? 'negative' : 'other';
    } else if (typeof o.category === 'string' && (REPORT_CATEGORIES as readonly string[]).includes(o.category)) {
      category = o.category as QuestionCategory;
    } else {
      throw new Error(`${where}: category は ${REPORT_CATEGORIES.join(' | ')} のいずれかにしてください`);
    }
    if ((category === 'negative') !== (expectedDocIds.length === 0)) {
      throw new Error(`${where}: expectedDocIds が空なのは category が negative の質問だけです`);
    }
    let id = `r${String(i + 1).padStart(2, '0')}`;
    if (o.id !== undefined) {
      if (typeof o.id !== 'string' || o.id.trim() === '') throw new Error(`${where}: id は空でない文字列にしてください`);
      id = o.id;
    }
    if (ids.has(id)) throw new Error(`${where}: id "${id}" が重複しています`);
    ids.add(id);
    return {
      id,
      text: o.text,
      ...(o.areaId !== undefined ? { areaId: o.areaId as string } : {}),
      expectedDocIds,
      category,
    };
  });
}

// ---- seed ----

export interface SeedDeps {
  search: KnowledgeSearch;
  blob: BlobStore;
  /** 取り込み待ちの間隔。テストでは待たない関数を渡す。 */
  sleep: (ms: number) => Promise<void>;
  progress?: (line: string) => void;
}

export interface SeedReport {
  docCount: number;
  /** upsert の戻りが indexed だった数 / accepted だった数。 */
  indexed: number;
  accepted: number;
  /** accepted の取り込みを待った時間（ミリ秒。待たなかったら 0）。 */
  waitedMs: number;
}

export function sourceKeyOf(doc: KnowledgeDoc): string {
  return buildTextPath(doc.areaId, doc.docId);
}

/** 文書を BlobStore に書き、search.upsert() で索引に入れる。accepted が残るときは findIndexed で全件が揃うまで待つ（waitMs まで）。 */
export async function seedDocs(
  deps: SeedDeps,
  docs: readonly KnowledgeDoc[],
  options: { waitMs?: number; pollMs?: number } = {},
): Promise<SeedReport> {
  const waitMs = options.waitMs ?? DEFAULT_WAIT_INDEXED_MS;
  const pollMs = options.pollMs ?? POLL_INTERVAL_MS;
  let indexed = 0;
  let accepted = 0;
  for (const doc of docs) {
    const key = sourceKeyOf(doc);
    await deps.blob.put(key, renderDocText(doc), { contentType: 'text/plain; charset=utf-8' });
    const result = await deps.search.upsert({ docId: doc.docId, areaId: doc.areaId, source: { key } });
    if (result.status === 'indexed') indexed += 1;
    else accepted += 1;
  }
  deps.progress?.(`[eval] seed: ${docs.length} 件を取り込み（反映済み ${indexed}、受付のみ ${accepted}）`);

  let waitedMs = 0;
  if (accepted > 0) {
    const sources = docs.map((d) => ({ key: sourceKeyOf(d) }));
    for (;;) {
      const done = await deps.search.findIndexed(sources);
      if (sources.every((s) => done.has(s.key))) break;
      if (waitedMs >= waitMs) {
        const missing = sources.filter((s) => !done.has(s.key)).length;
        throw new Error(`索引への取り込みが ${Math.round(waitMs / 1000)} 秒で終わりませんでした（未反映 ${missing} / ${sources.length} 件）`);
      }
      await deps.sleep(pollMs);
      waitedMs += pollMs;
    }
    deps.progress?.(`[eval] seed: 取り込み完了（待ち ${Math.round(waitedMs / 1000)} 秒）`);
  }
  return { docCount: docs.length, indexed, accepted, waitedMs };
}

/** seed した文書の後片付け（索引と BlobStore から消す）。失敗しても続け、失敗した件数を返す。 */
export async function cleanupDocs(deps: Pick<SeedDeps, 'search' | 'blob'>, docs: readonly KnowledgeDoc[]): Promise<number> {
  let failures = 0;
  for (const doc of docs) {
    const key = sourceKeyOf(doc);
    try {
      await deps.search.removeBySource({ key });
      await deps.blob.delete(key);
    } catch {
      failures += 1;
    }
  }
  return failures;
}

// ---- 実行 ----

export interface RunDeps {
  search: KnowledgeSearch;
  /** seed ありでは必須。 */
  blob?: BlobStore;
  /** seed ありでは必須（real では使わない）。 */
  docs?: readonly KnowledgeDoc[];
  questions: readonly RunQuestion[];
  sleep?: (ms: number) => Promise<void>;
  progress?: (line: string) => void;
}

export interface RunOptions {
  /** true なら seed しない（既存の索引に流す）。 */
  real: boolean;
  limit: number | 'all';
  hitLimit?: number;
  waitIndexedMs?: number;
  /** seed ありのとき、終わったあとに索引と BlobStore から消すか（既定 true）。 */
  cleanup?: boolean;
}

export interface RunResult {
  real: boolean;
  limit: number | 'all';
  hitLimit: number;
  /** 渡された質問の数 / 実際に流した数。 */
  totalQuestions: number;
  seed: SeedReport | null;
  cleanupFailures: number;
  results: QuestionResult[];
  aggregate: Aggregate;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runEval(options: RunOptions, deps: RunDeps): Promise<RunResult> {
  const hitLimit = options.hitLimit ?? HIT_LIMIT;
  const progress = deps.progress ?? (() => undefined);
  const questions = selectQuestions(deps.questions, options.limit);
  const { blob, docs } = deps;
  if (!options.real && (!blob || !docs)) throw new Error('seed ありの実行には blob と docs が必要です');

  let seed: SeedReport | null = null;
  const seeded: readonly KnowledgeDoc[] = options.real ? [] : (docs ?? []);
  const results: QuestionResult[] = [];
  let failure: { error: unknown } | null = null;
  try {
    if (!options.real && blob) {
      seed = await seedDocs({ search: deps.search, blob, sleep: deps.sleep ?? realSleep, progress }, seeded, {
        waitMs: options.waitIndexedMs,
      });
    }
    for (const q of questions) {
      let hits: KnowledgeHit[] = [];
      let error: string | null = null;
      try {
        hits = await deps.search.search({ text: q.text, ...(q.areaId !== undefined ? { areaId: q.areaId } : {}), limit: hitLimit });
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      results.push(scoreQuestion(q, hits, error));
      progress(`[eval] ${results.length}/${questions.length} ${q.id} ${q.category}${error ? ` エラー: ${error}` : ''}`);
    }
  } catch (error) {
    failure = { error };
  }

  // seed ありは、成功しても失敗しても後片付けをする（索引が実際のものでも合成データを残さない）
  let cleanupFailures = 0;
  if (!options.real && blob && (options.cleanup ?? true)) {
    cleanupFailures = await cleanupDocs({ search: deps.search, blob }, seeded);
    if (cleanupFailures > 0) progress(`[eval] 後片付けに失敗した文書があります（${cleanupFailures} 件）`);
  }
  if (failure) throw failure.error;

  return {
    real: options.real,
    limit: options.limit,
    hitLimit,
    totalQuestions: deps.questions.length,
    seed,
    cleanupFailures,
    results,
    aggregate: aggregate(results),
  };
}
