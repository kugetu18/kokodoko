// 出力: run ごとに result.json と summary.md（<outBase>/knowledge/<runId>/）。stderr 用の要約も作る。
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORY_LABELS_JA } from './dataset';
import type { RunConfig } from './runConfig';
import { CHAT_PAGE_SIZE, SUGGEST_RETENTION_RATIO, type Distribution, type QuestionCategory, type QuestionResult, type RankingMetrics, type RunResult } from './runner';

/** result.json の版。 */
export const RESULT_JSON_SCHEMA_VERSION = 1;
/** 正解の文書が上位 3 件に入る率の目標値。 */
export const HIT3_TARGET = 0.9;

export const CATEGORY_LABELS: Record<QuestionCategory, string> = { ...CATEGORY_LABELS_JA, other: 'その他' };

export interface ReportMeta {
  finishedAt: string;
  gitCommit: string | null;
  /** 合成データ（文書と質問）のハッシュ。--real では質問の JSON のハッシュ。 */
  dataHash: string | null;
  docCount: number;
}

export interface ResultJson {
  schemaVersion: number;
  runId: string;
  config: {
    real: boolean;
    limit: number | 'all';
    questionsPath: string | null;
    knowledgeSearch: string | null;
    blobStore: string | null;
    dataStore: string | null;
    embeddingProvider: string | null;
    hitLimit: number;
    startedAt: string;
    finishedAt: string;
    gitCommit: string | null;
    dataHash: string | null;
    docCount: number;
    totalQuestions: number;
    selectedCount: number;
  };
  seed: RunResult['seed'];
  cleanupFailures: number;
  aggregate: RunResult['aggregate'];
  results: QuestionResult[];
}

export function gitCommit(cwd: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function buildResultJson(config: RunConfig, result: RunResult, meta: ReportMeta): ResultJson {
  return {
    schemaVersion: RESULT_JSON_SCHEMA_VERSION,
    runId: config.runId,
    config: {
      real: config.real,
      limit: config.limit,
      questionsPath: config.questionsPath,
      knowledgeSearch: config.knowledgeSearch,
      blobStore: config.blobStore,
      dataStore: config.dataStore,
      embeddingProvider: config.embeddingProvider,
      hitLimit: result.hitLimit,
      startedAt: config.startedAt,
      finishedAt: meta.finishedAt,
      gitCommit: meta.gitCommit,
      dataHash: meta.dataHash,
      docCount: meta.docCount,
      totalQuestions: result.totalQuestions,
      selectedCount: result.results.length,
    },
    seed: result.seed,
    cleanupFailures: result.cleanupFailures,
    aggregate: result.aggregate,
    results: result.results,
  };
}

// ---- 書式 ----

export function pct(value: number | null): string {
  return value === null ? '-' : `${(value * 100).toFixed(1)}%`;
}
export function num(value: number | null, digits = 3): string {
  return value === null ? '-' : value.toFixed(digits);
}
function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
function table(header: string[], rows: string[][]): string[] {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ];
}
function hitsText(r: QuestionResult, n = 3): string {
  if (r.error) return `エラー: ${r.error}`;
  if (r.hits.length === 0) return '（なし）';
  return r
    .hits.slice(0, n)
    .map((h) => `${h.docId}${typeof h.score === 'number' ? `(${h.score.toFixed(3)})` : ''}`)
    .join(', ');
}
function metricsRow(label: string, m: RankingMetrics): string[] {
  return [label, String(m.count), pct(m.hit1), pct(m.hit3), num(m.mrr), String(m.errors)];
}
function distRow(label: string, d: Distribution | null, undef: number | null): string[] {
  if (d === null) return [label, '0', '-', '-', '-', '-', '-', '-', '-', undef === null ? '-' : String(undef)];
  return [label, String(d.count), num(d.min), num(d.p10), num(d.p25), num(d.p50), num(d.p75), num(d.p90), num(d.max), undef === null ? '-' : String(undef)];
}

/** 目安を出せないときの理由（summary.md と stderr に出す）。 */
export function noSuggestionReason(a: RunResult['aggregate']): string {
  if (a.retentionBase === 0) {
    return a.scores.correct === null
      ? 'score が無いので目安は出せない（EMBEDDING_PROVIDER=none など）。'
      : `上位 ${CHAT_PAGE_SIZE} 件に score のある正解が入っている質問が無いので、最小スコアの目安は出せません。`;
  }
  return '正解の残存率が計算できないため、最小スコアの目安は出せません。';
}

export function renderSummaryMd(config: RunConfig, result: RunResult, meta: ReportMeta): string {
  const a = result.aggregate;
  const lines: string[] = [];
  lines.push(`# eval-knowledge: ${config.runId}`, '');
  lines.push(
    `- モード: ${config.real ? 'real（既存の索引に流した。seed なし）' : 'seed あり（合成データを取り込んで流した）'}`,
    `- KNOWLEDGE_SEARCH: ${config.knowledgeSearch ?? '未設定（既定）'}、BLOB_STORE: ${config.blobStore ?? '未設定（既定）'}、DATA_STORE: ${config.dataStore ?? '未設定（既定）'}、EMBEDDING_PROVIDER: ${
      config.embeddingProvider === 'none' ? 'none（BM25 のみ）' : (config.embeddingProvider ?? '未設定')
    }`,
    `- 質問: ${result.results.length} 件（全 ${result.totalQuestions} 件、--limit ${config.limit}）。1 質問あたり上位 ${result.hitLimit} 件を取得`,
    `- 開始: ${config.startedAt}、終了: ${meta.finishedAt}、commit: ${meta.gitCommit ?? '不明'}、データ: ${meta.dataHash ?? '-'}`,
  );
  if (result.seed) {
    lines.push(
      `- seed: ${result.seed.docCount} 件（反映済み ${result.seed.indexed}、受付のみ ${result.seed.accepted}、待ち ${Math.round(result.seed.waitedMs / 1000)} 秒）、後片付けの失敗 ${result.cleanupFailures} 件`,
    );
  }
  lines.push('');

  const hit3 = a.overall.hit3;
  const verdict = hit3 === null ? '-' : hit3 >= HIT3_TARGET ? '達成' : '未達';
  lines.push('## 全体（正解のある質問）', '');
  lines.push(
    ...table(['指標', '値'], [
      ['質問数', String(a.overall.count)],
      ['hit@1', pct(a.overall.hit1)],
      [`hit@3（目標 ${pct(HIT3_TARGET)}）`, `${pct(a.overall.hit3)}（${verdict}）`],
      ['MRR', num(a.overall.mrr)],
      ['検索の失敗', String(a.overall.errors)],
    ]),
    '',
  );

  lines.push('## 種類別', '');
  lines.push(
    ...table(
      ['種類', '質問数', 'hit@1', 'hit@3', 'MRR', '失敗'],
      a.byCategory.map((c) => metricsRow(CATEGORY_LABELS[c.category], c.metrics)),
    ),
    '',
  );

  lines.push('## 該当なし（negative）', '');
  if (a.negative.count === 0) {
    lines.push('該当なしの質問はありません。', '');
  } else {
    lines.push(
      `- 質問数: ${a.negative.count}、何かを返した: ${a.negative.returnedAny}（足切りなし）、検索の失敗: ${a.negative.errors}`,
      `- 上位 3 件のスコアの最大の分布は下の表の「negative 上位3最大」。この値より上に最小スコアを置くと、該当なしを何も返さなくできる。`,
      '',
    );
  }

  const s = a.scores;
  lines.push('## スコアの分布', '');
  lines.push(
    ...table(
      ['対象', '件数', '最小', 'p10', 'p25', 'p50', 'p75', 'p90', '最大', 'score なし'],
      [
        distRow('正解の文書', s.correct, s.undefinedCorrect),
        distRow('正解でない文書', s.incorrect, s.undefinedIncorrect),
        distRow('negative 上位3最大', s.negativeTop3Max, null),
      ],
    ),
    '',
    '正解でない文書には、該当なしの質問に返った文書も含む。score が無いヒットは分布に入れず、右端の列で数える。',
    '',
  );

  lines.push('## 最小スコア（足切り）を動かしたとき', '');
  lines.push(
    `chat と同じ順序で、検索の上位 ${CHAT_PAGE_SIZE} 件を取ってから足切りした結果で数える（4 位以下は足切りの前に捨てられる）。`,
    '',
    ...table(
      ['最小スコア', '正解の残存率（上位 3 件）', '足切り後の hit@3', 'negative で何も返さない率'],
      a.thresholds.map((t) => [t.minScore.toFixed(2), pct(t.retention), pct(t.hit3), pct(t.negativeEmpty)]),
    ),
    '',
    `- 正解の残存率: 上位 ${CHAT_PAGE_SIZE} 件に score のある正解が入っている質問（${a.retentionBase} 件）のうち、足切り（score >= 最小スコア）のあとも score のある正解が残る質問の割合。`,
    `- 足切り後の hit@3: 上位 ${CHAT_PAGE_SIZE} 件を足切りしたあとに正解が残る質問 / 正解のある質問。`,
    `- negative で何も返さない率: 該当なしの質問のうち、上位 ${CHAT_PAGE_SIZE} 件を足切りしたあとに 1 件も残らない質問の割合（検索の失敗は除く）。`,
    '- score が無いヒットは足切りでは落とせないので、足切り後の hit@3 と negative の率では常に残るものとして数える。残存率の分母には入れない。',
    '',
  );
  const sg = a.suggestedMinScore;
  if (sg) {
    lines.push(
      `目安: 正解の残存率が足切りなしの ${Math.round(SUGGEST_RETENTION_RATIO * 100)}% 以上を保つ最大の最小スコアは ${sg.minScore.toFixed(2)}`,
      `（残存率 ${pct(sg.retention)}、足切り後の hit@3 ${pct(sg.hit3)}、negative で何も返さない率 ${pct(sg.negativeEmpty)}）。`,
      '',
    );
  } else {
    lines.push(`目安: ${noSuggestionReason(a)}`, '');
  }

  const misses = result.results.filter((r) => r.expectedDocIds.length > 0 && !r.hit3);
  lines.push(`## hit@3 を外した質問（${misses.length} 件）`, '');
  if (misses.length === 0) lines.push('なし', '');
  else {
    lines.push(
      ...table(
        ['id', '種類', '質問', '正解', '最良の順位', '上位 3 件'],
        misses.map((r) => [
          r.id,
          CATEGORY_LABELS[r.category],
          cell(r.text),
          r.expectedDocIds.join(', '),
          r.rank === null ? `圏外（${result.hitLimit} 位まで）` : String(r.rank),
          cell(hitsText(r)),
        ]),
      ),
      '',
    );
  }

  const negHits = result.results.filter((r) => r.expectedDocIds.length === 0 && r.hits.length > 0);
  if (negHits.length > 0) {
    lines.push(`## 該当なしの質問に返った文書（${negHits.length} 件）`, '');
    lines.push(
      ...table(
        ['id', '質問', '上位 3 件'],
        negHits.map((r) => [r.id, cell(r.text), cell(hitsText(r))]),
      ),
      '',
    );
  }
  return lines.join('\n');
}

/** stderr に出す要約（1 行ずつ）。 */
export function formatStderrSummary(result: RunResult): string[] {
  const a = result.aggregate;
  const lines: string[] = [];
  lines.push(
    `[eval] 結果: 質問 ${a.overall.count} 件（該当なし ${a.negative.count} 件）  hit@1 ${pct(a.overall.hit1)}  hit@3 ${pct(a.overall.hit3)}（目標 ${pct(HIT3_TARGET)}）  MRR ${num(a.overall.mrr)}`,
  );
  for (const c of a.byCategory) {
    lines.push(`[eval]   ${CATEGORY_LABELS[c.category]}: hit@3 ${pct(c.metrics.hit3)}  MRR ${num(c.metrics.mrr)}（${c.metrics.count} 件）`);
  }
  const s = a.scores;
  lines.push(
    `[eval] score p50: 正解 ${num(s.correct?.p50 ?? null)} / 不正解 ${num(s.incorrect?.p50 ?? null)}、negative 上位3最大 p50 ${num(s.negativeTop3Max?.p50 ?? null)} p90 ${num(s.negativeTop3Max?.p90 ?? null)}、score なし ${s.undefinedCorrect + s.undefinedIncorrect} 件`,
  );
  const sg = a.suggestedMinScore;
  if (sg) {
    lines.push(
      `[eval] 最小スコアの目安 ${sg.minScore.toFixed(2)}: 正解の残存率 ${pct(sg.retention)}（上位 ${CHAT_PAGE_SIZE} 件に score のある正解が入っている ${a.retentionBase} 件のうち、足切り後も score のある正解が残る割合）、negative で何も返さない率 ${pct(sg.negativeEmpty)}`,
    );
  } else {
    lines.push(`[eval] 最小スコアの目安: ${noSuggestionReason(a)}`);
  }
  const errors = a.overall.errors + a.negative.errors;
  if (errors > 0) lines.push(`[eval] 検索の失敗: ${errors} 件`);
  return lines;
}

export interface WrittenReport {
  dir: string;
  summaryMd: string;
  resultJson: string;
}

export function writeReport(config: RunConfig, result: RunResult, meta: ReportMeta): WrittenReport {
  mkdirSync(config.outDir, { recursive: true });
  const resultJson = join(config.outDir, 'result.json');
  const summaryMd = join(config.outDir, 'summary.md');
  writeFileSync(resultJson, `${JSON.stringify(buildResultJson(config, result, meta), null, 2)}\n`, 'utf8');
  writeFileSync(summaryMd, `${renderSummaryMd(config, result, meta)}\n`, 'utf8');
  return { dir: config.outDir, summaryMd, resultJson };
}
