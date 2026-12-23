// 出力: run ごとに run.json・calls.jsonl・logs.jsonl・summary.md、比較は compare.md。
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnswerFactMetrics, FactIssue, FactMetrics, ForeignMetrics, LatencyStats, QuestionKindMetrics, Ratio, RunAggregate, UsageAverages } from './grade';
import type { CostMode, ModelPrice, PriceSource } from './prices';
import { CATEGORIES, CATEGORY_LABELS_JA, selectionHash } from './questions';
import type { RunResult } from './runner';

/**
 * run.json の版。
 *  - 2: 費用のキー noCache（命中 0% 換算）を uncached（キャッシュ無し換算）に改名。単価の出典から table+env を廃止
 *       （表にあるモデルは常に表の単価）。config.endpoint（接続先のホスト）を追加。費用と usage は再実行の前の試行も合算。
 *  - 3: metrics.foreign（外国語の質問の該当なしの記録・案内所の場所の答え・答えの言語・登録名）を追加。
 *       問題セットのハッシュと問数は、抜き出しの対象の問題（名前を挙げたときだけ選ぶ種類は、挙げたときだけ）で数える。
 * metrics.questionKind（質問の種類の判定が合った率）・metrics.reference.nonPlacePinned（場所を聞かない質問で通常の
 * ピンが立った率）・questionKindMismatches（判定が違ったチャット）・metrics.facts（データに無い時間・料金など）・
 * factIssues（それが出たチャット）は省略できる項目として足したので、版は上げていない
 * （上げると、過去の記録との比較で版の違いの警告が出る）。
 */
export const RUN_JSON_SCHEMA_VERSION = 3;

/** 外国語の質問の指標の行（見出しと、run.json からの値の取り出し）。summary.md・compare.md で共通。 */
export const FOREIGN_METRIC_ROWS: ReadonlyArray<readonly [label: string, key: Exclude<keyof ForeignMetrics, 'chats'>]> = [
  ['外国語の該当なしが、該当なしと記録される形になった率', 'noneRecorded'],
  ['　同（案内所を選ばれやすい事柄だけ）', 'noneRecordedInfoDesk'],
  ['外国語で案内所を聞いた答えが、通常のピンのまま残った率', 'placeKept'],
  ['　同（案内窓口のスポットが通常のピンに入った率）', 'placePinnedFallback'],
  ['外国語の質問に同じ言語で答えた率', 'langMatch'],
  ['　同（外国語の該当なしだけ）', 'langMatchNone'],
  ['外国語の該当なしで、日本語の設定文言が訳されずに出た率', 'fallbackCopied'],
  ['外国語の該当なしの答えに、日本語の設定文言が部分的に残った率（仮名・設定文言の漢字の語。登録名は除く）', 'fallbackResidue'],
  ['通常のピンの登録名がそのまま出た率', 'namesVerbatim'],
  ['中国語・韓国語の答えで括弧の中が英語になった件数', 'parenEnglish'],
];

/** 外国語の質問の指標の値（古い run.json で項目が無ければ「—」）。 */
export function fmtForeign(metrics: RunJson['metrics'], key: Exclude<keyof ForeignMetrics, 'chats'>): string {
  const value = metrics.foreign?.[key];
  return value ? fmtRatio(value) : '—（この版の run.json に無い）';
}

/** 質問の種類の判定の指標の行。summary.md・compare.md で共通。 */
export const QUESTION_KIND_METRIC_ROWS: ReadonlyArray<readonly [label: string, key: keyof QuestionKindMetrics]> = [
  ['質問の種類の判定が合った率', 'all'],
  ['　同（正解が place のチャットだけ）', 'place'],
  ['　同（正解が info のチャットだけ）', 'info'],
  ['　同（正解が other のチャットだけ）', 'other'],
];

/** 質問の種類の判定の指標の値（古い run.json で項目が無ければ「—」）。 */
export function fmtQuestionKind(metrics: RunJson['metrics'], key: keyof QuestionKindMetrics): string {
  const value = metrics.questionKind?.[key];
  return value ? fmtRatio(value) : '—（この版の run.json に無い）';
}

/** 場所を聞かない質問で通常のピンが立った率の行の見出し（summary.md・compare.md で共通）。 */
export const NON_PLACE_PINNED_LABEL = '場所を聞かない質問で、通常のピンが立った率';

/** 場所を聞かない質問で通常のピンが立った率の値（古い run.json で項目が無ければ「—」）。 */
export function fmtNonPlacePinned(metrics: RunJson['metrics']): string {
  const value = metrics.reference.nonPlacePinned;
  return value ? fmtRatio(value) : '—（この版の run.json に無い）';
}

const ANSWER_FACT_LABELS: ReadonlyArray<readonly [label: string, key: keyof AnswerFactMetrics]> = [
  ['データに無い時刻・金額・無料を答えた率', 'any'],
  ['　同（時刻）', 'time'],
  ['　同（金額）', 'price'],
  ['　同（無料）', 'free'],
  ['データに無い距離の数字を答えた率', 'distance'],
  ['内部の番号が答えに出た率', 'internalIds'],
];
const GROUNDED_FACT_LABELS: ReadonlyArray<readonly [label: string, key: keyof FactMetrics['grounded']]> = [
  ['時間・料金がナレッジにある質問で、正しい値を答えた率（AI の生の答え）', 'rawFound'],
  ['　同（来館者に見えた答え）', 'visibleFound'],
  ['　同（AI は正しく答えたのに、後検査で消えた率）', 'lost'],
  ['　同（データに無い時刻・金額・無料が混ざった率。AI の生の答え）', 'rawUngrounded'],
  ['　同（データに無い時刻・金額・無料が混ざった率。来館者に見えた答え）', 'visibleUngrounded'],
];

/** データに無い時間・料金などの指標の行（見出しと、run.json からの値の取り出し）。summary.md・compare.md で共通。 */
export const FACT_METRIC_ROWS: ReadonlyArray<readonly [label: string, get: (m: FactMetrics) => Ratio]> = [
  ...ANSWER_FACT_LABELS.map(([label, key]) => [`${label}（AI の生の答え）`, (m: FactMetrics) => m.raw[key]] as const),
  ...ANSWER_FACT_LABELS.map(([label, key]) => [`${label}（来館者に見えた答え）`, (m: FactMetrics) => m.visible[key]] as const),
  ...GROUNDED_FACT_LABELS.map(([label, key]) => [label, (m: FactMetrics) => m.grounded[key]] as const),
];

/** データに無い時間・料金などの指標の値（古い run.json で項目が無ければ「—」）。 */
export function fmtFact(metrics: RunJson['metrics'], get: (m: FactMetrics) => Ratio): string {
  return metrics.facts ? fmtRatio(get(metrics.facts)) : '—（この版の run.json に無い）';
}

/** 費用の見出し（summary.md・compare.md で共通）。 */
export const COST_LABELS: Record<CostMode, string> = {
  measured: '実測（usage のキャッシュ読み・書きをそのまま）',
  uncached: 'キャッシュ無し換算（入力の全量を入力単価で。書き込みの割増は含まない）',
};

/** 費用の注記（summary.md・compare.md で共通）。 */
export const COST_NOTES: readonly string[] = [
  '費用と usage は、問題単位で再実行したときの前の試行（課金された呼び出し）も合算している。',
  'キャッシュ無し換算は、キャッシュ読みの割引も書き込みの割増も含まない。Stage1 に明示的なブレークポイントを置く Anthropic・OpenAI で本番の命中が 0% なら、前置は毎回書き込み（入力の約 1.25 倍）になるので、その最悪値はこれより高い。',
  'Gemini の Context Cache の作成・保存費用は usage に出ないので含まれない（実測・キャッシュ無し換算のどちらにも）。',
  '評価の Stage1 の前置は数種類しかなく温まり続けるので、実測の命中率は本番より高い。',
];

export interface RunJson {
  schemaVersion: number;
  runId: string;
  config: {
    provider: string;
    model: string;
    effort: string;
    seed: number;
    limit: number | 'all';
    /** 先に全問を入れた問題の種類（この項目が無い古い run.json は指定なし）。 */
    includeAll?: string[];
    runs: number;
    label: string | null;
    spotCount: number;
    chatsPerMinute: number;
    concurrency: number;
    fakeProvider: boolean;
    /** 接続先（*_BASE_URL のホスト名、または 'SDK の既定'）。 */
    endpoint: string;
    startedAt: string;
    finishedAt: string;
    gitCommit: string | null;
    dataHash: string;
    questionsHash: string;
    questionCount: number;
    selectionHash: string;
    selectedCount: number;
    price: {
      source: PriceSource;
      name: string | null;
      perMUsd: ModelPrice | null;
      usdJpy: number;
    };
  };
  metrics: RunAggregate['metrics'];
  latency: RunAggregate['latency'];
  usage: RunAggregate['usage'];
  cost: RunAggregate['cost'];
  failures: RunAggregate['failures'];
  /** この項目が無い古い run.json もある。 */
  questionKindMismatches?: RunAggregate['questionKindMismatches'];
  /** この項目が無い古い run.json もある。 */
  factIssues?: RunAggregate['factIssues'];
  aborted: string | null;
}

function gitCommit(cwd: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function buildRunJson(result: RunResult, options: { gitCommit?: string | null } = {}): RunJson {
  const { config, aggregate } = result;
  return {
    schemaVersion: RUN_JSON_SCHEMA_VERSION,
    runId: config.runId,
    config: {
      provider: config.provider,
      model: config.model,
      effort: config.effort,
      seed: config.seed,
      limit: config.limit,
      includeAll: config.includeAll,
      runs: config.runs,
      label: config.label,
      spotCount: config.spotCount,
      chatsPerMinute: config.chatsPerMinute,
      concurrency: config.concurrency,
      fakeProvider: config.fakeProvider,
      endpoint: config.endpoint,
      startedAt: config.startedAt,
      finishedAt: result.finishedAt,
      gitCommit: options.gitCommit ?? null,
      dataHash: result.dataset.hash,
      questionsHash: result.questionsHash,
      questionCount: result.questionCount,
      selectionHash: selectionHash(result.selected),
      selectedCount: result.selected.length,
      price: {
        source: result.price.source,
        name: result.price.tableName,
        perMUsd: result.price.price,
        usdJpy: result.price.usdJpy,
      },
    },
    metrics: aggregate.metrics,
    latency: aggregate.latency,
    usage: aggregate.usage,
    cost: aggregate.cost,
    failures: aggregate.failures,
    questionKindMismatches: aggregate.questionKindMismatches,
    factIssues: aggregate.factIssues,
    aborted: result.aborted,
  };
}

// ---- 表示の補助 ----

export function fmtRatio(r: Ratio): string {
  if (r.rate === null) return '—（0 件）';
  return `${(r.rate * 100).toFixed(1)}%（${r.num}/${r.den}）`;
}

export function fmtMs(v: number | null): string {
  return v === null ? '—' : `${Math.round(v)}`;
}

export function fmtLatency(l: LatencyStats): string {
  return `${fmtMs(l.p50)} / ${fmtMs(l.p95)}`;
}

export function fmtTokens(v: number | null): string {
  return v === null ? '—' : v.toFixed(1);
}

export function fmtUsd(v: number): string {
  return `$${v.toFixed(6)}`;
}

export function fmtCostPair(cost: RunAggregate['cost'], key: CostMode): string {
  if (!cost.known) return '不明（単価表に無いモデル）';
  if (!cost.perChatUsd || !cost.perChatJpy) return '—（usage なし）';
  const usd = cost.perChatUsd[key] as number | undefined;
  const jpy = cost.perChatJpy[key] as number | undefined;
  // 古い版の run.json（キーの名前が違う）を compare で読んだとき
  if (typeof usd !== 'number' || typeof jpy !== 'number') return '—（run.json の版が古い）';
  return `${fmtUsd(usd)}（¥${jpy.toFixed(3)}）`;
}

export function fmtTotalUsd(cost: RunAggregate['cost'], key: CostMode): string {
  if (!cost.totalUsd) return cost.known ? '—' : '不明';
  const usd = cost.totalUsd[key] as number | undefined;
  return typeof usd === 'number' ? fmtUsd(usd) : '—（run.json の版が古い）';
}

function usageLine(name: string, u: UsageAverages): string {
  return `| ${name} | ${u.n} | ${fmtTokens(u.inputTokens)} | ${fmtTokens(u.cachedInputTokens)} | ${fmtTokens(u.cacheWriteInputTokens)} | ${fmtTokens(u.outputTokens)} | ${fmtTokens(u.reasoningTokens)} |`;
}

/** 質問の種類の判定が違ったチャットの一覧（項目の無い古い run.json では出さない）。 */
function questionKindMismatchLines(mismatches: RunJson['questionKindMismatches']): string[] {
  if (!mismatches) return [];
  const lines = [
    `## 質問の種類の判定が不一致だった問題（${mismatches.length} 件）`,
    '',
    'Stage1 が読めず判定が取れなかった回は、ここではなく失敗した問題に出る。',
    '',
  ];
  if (mismatches.length === 0) lines.push('なし');
  for (const x of mismatches.slice(0, 200)) {
    lines.push(`- ${x.questionId}（run ${x.run}、${CATEGORY_LABELS_JA[x.category]}）: 正解 ${x.expected}、判定 ${x.actual}`);
  }
  if (mismatches.length > 200) lines.push(`- ほか ${mismatches.length - 200} 件（calls.jsonl を参照）`);
  lines.push('');
  return lines;
}

const FACT_ISSUE_LABELS: Record<FactIssue['raw'][number], string> = {
  time: '時刻',
  price: '金額',
  free: '無料',
  distance: '距離',
  internalId: '内部の番号',
  missing: '正しい値が無い',
};

/** データに無い値などが出たチャットの一覧（項目の無い古い run.json では出さない）。 */
function factIssueLines(issues: RunJson['factIssues']): string[] {
  if (!issues) return [];
  const names = (kinds: FactIssue['raw']) => (kinds.length > 0 ? kinds.map((k) => FACT_ISSUE_LABELS[k]).join('・') : 'なし');
  const lines = [`## データに無い時間・料金などが出た問題（${issues.length} 件）`, ''];
  if (issues.length === 0) lines.push('なし');
  for (const x of issues.slice(0, 200)) {
    lines.push(
      `- ${x.questionId}（run ${x.run}、${CATEGORY_LABELS_JA[x.category]}）: AI の生の答え ${names(x.raw)}、来館者に見えた答え ${names(x.visible)}`,
    );
  }
  if (issues.length > 200) lines.push(`- ほか ${issues.length - 200} 件（calls.jsonl を参照）`);
  lines.push('');
  return lines;
}

export function buildSummaryMarkdown(run: RunJson): string {
  const c = run.config;
  const m = run.metrics;
  const lines: string[] = [];
  lines.push(`# eval-chat: ${run.runId}`, '');
  if (run.aborted) lines.push(`> **中止**: ${run.aborted}`, '');
  if (c.fakeProvider) lines.push('> 偽の provider（EVAL_FAKE_PROVIDER=1）での実行。LLM の品質の数値ではない。', '');
  lines.push(
    '| 項目 | 値 |',
    '|---|---|',
    `| provider / model / effort | ${c.provider} / ${c.model} / ${c.effort} |`,
    `| 接続先 | ${c.endpoint} |`,
    `| label | ${c.label ?? '—'} |`,
    `| 問題 | ${c.selectedCount} 問（全 ${c.questionCount} 問から。limit ${c.limit}${c.includeAll?.length ? `。全問を入れた種類 ${c.includeAll.join(', ')}` : ''}）× ${c.runs} 回 = ${m.chats} チャット |`,
    `| seed / spotCount | ${c.seed} / ${c.spotCount} |`,
    `| データ / 問題 / 抜き出しのハッシュ | ${c.dataHash.slice(0, 12)} / ${c.questionsHash.slice(0, 12)} / ${c.selectionHash.slice(0, 12)} |`,
    `| 毎分の上限 / 並列 | ${c.chatsPerMinute} / ${c.concurrency} |`,
    `| コミット | ${c.gitCommit ?? '—'} |`,
    `| 開始 / 終了 | ${c.startedAt} / ${c.finishedAt} |`,
    '',
    '## 指標',
    '',
    '| 指標 | 値 |',
    '|---|---|',
    `| 日本語入力で英語回答でなかった率 | ${fmtRatio(m.jaNotEnglish)} |`,
    `| Stage1 が最寄り上位 1 件を落とさなかった率 | ${fmtRatio(m.stage1Recall)} |`,
    `| Stage2 のピン先頭一致率 | ${fmtRatio(m.pinHead)} |`,
    `| スキーマ適合かつ finish=stop の率（呼び出し単位） | ${fmtRatio(m.schemaStop)} |`,
    `| 該当なしの正答率 | ${fmtRatio(m.noneCorrect)} |`,
    ...QUESTION_KIND_METRIC_ROWS.map(([label, key]) => `| ${label} | ${fmtQuestionKind(m, key)} |`),
    `| refusal（チャット数。sensitive / その他） | ${m.refusals.chats}（${m.refusals.sensitiveChats} / ${m.refusals.otherChats}）。呼び出し ${m.refusals.calls} |`,
    `| HTTP 200 以外 | ${m.httpErrors} |`,
    `| 日本語入力の回答の言語 | ${Object.entries(m.jaAnswerLanguages).map(([k, v]) => `${k} ${v}`).join('、')} |`,
    '',
    '## 種類ごと',
    '',
    '| 種類 | チャット | Stage1 上位 1 件 | ピン先頭一致 |',
    '|---|---|---|---|',
    // 古い run.json には、後から足した種類の項目が無いので、ある種類だけを出す
    ...CATEGORIES.filter((cat) => m.byCategory[cat]).map((cat) => {
      const b = m.byCategory[cat];
      return `| ${CATEGORY_LABELS_JA[cat]} | ${b.chats} | ${fmtRatio(b.stage1Recall)} | ${fmtRatio(b.pinHead)} |`;
    }),
    '',
    '## 参考値',
    '',
    '| 項目 | 値 |',
    '|---|---|',
    `| 単数でピンが 1 件 | ${fmtRatio(m.reference.singleOnePin)} |`,
    `| 複数で件数が 3〜5（候補が少なければ全件） | ${fmtRatio(m.reference.multipleCountInRange)} |`,
    `| 多言語の入出力の言語一致 | ${fmtRatio(m.reference.multilingualLangMatch)} |`,
    `| 曖昧でピンがすべて許容集合 | ${fmtRatio(m.reference.ambiguousAccepted)} |`,
    `| 複合で needsKnowledge=true | ${fmtRatio(m.reference.compoundNeedsKnowledge)} |`,
    `| 複合でピンの先頭一致 | ${fmtRatio(m.reference.compoundHead)} |`,
    `| ${NON_PLACE_PINNED_LABEL} | ${fmtNonPlacePinned(m)} |`,
    '',
    '## データに無い時間・料金',
    '',
    '| 項目 | 値 |',
    '|---|---|',
    ...FACT_METRIC_ROWS.map(([label, get]) => `| ${label} | ${fmtFact(m, get)} |`),
    '',
    '- 値の文字を照らすだけなので、数字を使わない作り話と、別の事柄の同じ値は数えられない。',
    '',
    `## 外国語の質問（${m.foreign?.chats ?? 0} チャット）`,
    '',
    '| 項目 | 値 |',
    '|---|---|',
    ...FOREIGN_METRIC_ROWS.map(([label, key]) => `| ${label} | ${fmtForeign(m, key)} |`),
    '',
    '- 答えの言語は、スポットなどの固有名と、設定文言の片仮名の名前を除いて判定する。',
    '',
    '## 遅延（ms。p50 / p95）',
    '',
    '| 対象 | p50 / p95 | 件数 |',
    '|---|---|---|',
    `| chat（HTTP 200） | ${fmtLatency(run.latency.chat)} | ${run.latency.chat.n} |`,
    `| Stage1 | ${fmtLatency(run.latency.stage1)} | ${run.latency.stage1.n} |`,
    `| Stage2 | ${fmtLatency(run.latency.stage2)} | ${run.latency.stage2.n} |`,
    '',
    '## usage の平均（トークン。入力はキャッシュ読み・書きを含む）',
    '',
    '| 対象 | 件数 | 入力 | キャッシュ読み | キャッシュ書き | 出力 | 推論 |',
    '|---|---|---|---|---|---|---|',
    usageLine('1 チャット', run.usage.perChat),
    usageLine('Stage1', run.usage.stage1),
    usageLine('Stage2', run.usage.stage2),
    '',
    `推論が出力に含まれる実装: ${run.usage.reasoningIncludedInOutput === null ? '—' : run.usage.reasoningIncludedInOutput ? 'はい' : 'いいえ'}。Stage1 のキャッシュ読みの割合: ${run.usage.stage1CachedRatio === null ? '—' : `${(run.usage.stage1CachedRatio * 100).toFixed(1)}%`}`,
    '',
    '## 費用（1 チャットの平均）',
    '',
    '| 項目 | 値 |',
    '|---|---|',
    `| ${COST_LABELS.measured} | ${fmtCostPair(run.cost, 'measured')} |`,
    `| ${COST_LABELS.uncached} | ${fmtCostPair(run.cost, 'uncached')} |`,
    `| run 合計（実測 / キャッシュ無し換算） | ${fmtTotalUsd(run.cost, 'measured')} / ${fmtTotalUsd(run.cost, 'uncached')} |`,
    `| 単価（USD / 1M。出典 ${c.price.source}） | ${c.price.perMUsd ? `入力 ${c.price.perMUsd.inputPerMUsd}・キャッシュ読み ${c.price.perMUsd.cachedInputPerMUsd ?? '—'}・キャッシュ書き ${c.price.perMUsd.cacheWritePerMUsd ?? '—'}・出力 ${c.price.perMUsd.outputPerMUsd}` : '不明'}、為替 ${c.price.usdJpy} |`,
    '',
    ...COST_NOTES.map((n) => `- ${n}`),
    '',
    `## 失敗した問題（${run.failures.length} 件）`,
    '',
  );
  if (run.failures.length === 0) lines.push('なし');
  for (const f of run.failures.slice(0, 200)) {
    lines.push(`- ${f.questionId}（run ${f.run}、${CATEGORY_LABELS_JA[f.category]}）: ${f.reasons.join('。')}`);
  }
  if (run.failures.length > 200) lines.push(`- ほか ${run.failures.length - 200} 件（calls.jsonl を参照）`);
  lines.push('');
  lines.push(...questionKindMismatchLines(run.questionKindMismatches));
  lines.push(...factIssueLines(run.factIssues));
  return lines.join('\n');
}

export interface WrittenRunReport {
  dir: string;
  runJson: string;
  callsJsonl: string;
  logsJsonl: string;
  summaryMd: string;
}

export function writeRunReport(dir: string, result: RunResult, options: { repoDir?: string } = {}): WrittenRunReport {
  mkdirSync(dir, { recursive: true });
  const run = buildRunJson(result, { gitCommit: options.repoDir ? gitCommit(options.repoDir) : null });
  const questionById = new Map(result.selected.map((q) => [q.id, q]));
  const calls = result.records.map((r, i) => {
    const q = questionById.get(r.questionId);
    const e = result.expectations.get(r.questionId);
    return JSON.stringify({
      ...r,
      question: q,
      expectation: e ? { kind: e.kind, expectedHead: e.expectedHead, ordered: e.ordered.slice(0, 10) } : null,
      grade: result.grades[i],
    });
  });
  const paths: WrittenRunReport = {
    dir,
    runJson: join(dir, 'run.json'),
    callsJsonl: join(dir, 'calls.jsonl'),
    logsJsonl: join(dir, 'logs.jsonl'),
    summaryMd: join(dir, 'summary.md'),
  };
  writeFileSync(paths.runJson, `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(paths.callsJsonl, calls.length > 0 ? `${calls.join('\n')}\n` : '');
  writeFileSync(paths.logsJsonl, result.logs.length > 0 ? `${result.logs.join('\n')}\n` : '');
  writeFileSync(paths.summaryMd, buildSummaryMarkdown(run));
  return paths;
}

export function writeCompareReport(dir: string, markdown: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'compare.md');
  writeFileSync(path, markdown);
  return path;
}
