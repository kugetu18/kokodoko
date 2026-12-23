// 複数の run.json の横並び（行が指標、列が run）。合否や採用の判定はしない。
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  COST_LABELS,
  COST_NOTES,
  FACT_METRIC_ROWS,
  FOREIGN_METRIC_ROWS,
  NON_PLACE_PINNED_LABEL,
  QUESTION_KIND_METRIC_ROWS,
  RUN_JSON_SCHEMA_VERSION,
  fmtCostPair,
  fmtFact,
  fmtForeign,
  fmtLatency,
  fmtNonPlacePinned,
  fmtQuestionKind,
  fmtRatio,
  fmtTokens,
  fmtTotalUsd,
  type RunJson,
} from './report';

export interface LoadedRun {
  dir: string;
  run: RunJson;
}

/** ディレクトリ（または run.json のパス）から run.json を読む。 */
export function loadRun(path: string): LoadedRun {
  const file = statSync(path).isDirectory() ? join(path, 'run.json') : path;
  const run = JSON.parse(readFileSync(file, 'utf8')) as RunJson;
  if (!run || typeof run !== 'object' || !run.config || !run.metrics) {
    throw new Error(`${file} は eval-chat の run.json ではありません`);
  }
  return { dir: path, run };
}

/** 値が run ごとに違えば、その値の一覧（「列名: 値」）を返す。 */
function differing(runs: readonly RunJson[], get: (r: RunJson) => unknown, width = 12): string | null {
  const values = runs.map((r) => String(get(r)));
  if (new Set(values).size <= 1) return null;
  return runs.map((r, i) => `${columnName(r)}: ${values[i].slice(0, width)}`).join('、');
}

/**
 * 比較の前提がそろっているかを調べる（そろわなくても集計はする。警告だけ）。
 * 項目ごとに別の文言にする: データ・問題が違う（同じ問題での比較ではない）と、limit・runs が違う（比較の前提が違う）を分ける。
 */
export function comparisonWarnings(runs: readonly RunJson[]): string[] {
  const warnings: string[] = [];
  const data = differing(runs, (r) => r.config.dataHash);
  if (data) warnings.push(`データのハッシュが run ごとに異なります（${data}）。別のデータ（スポット・アンカー）での比較です。`);
  const spotCount = differing(runs, (r) => r.config.spotCount);
  if (spotCount) warnings.push(`spotCount が run ごとに異なります（${spotCount}）。別のデータでの比較です。`);
  const seed = differing(runs, (r) => r.config.seed);
  if (seed) warnings.push(`seed が run ごとに異なります（${seed}）。データと問題が別のものになります。`);
  const questions = differing(runs, (r) => r.config.questionsHash);
  if (questions) warnings.push(`問題セットのハッシュが run ごとに異なります（${questions}）。同じ問題での比較になっていません。`);
  const selection = differing(runs, (r) => r.config.selectionHash);
  if (selection) warnings.push(`抜き出した問題のハッシュが run ごとに異なります（${selection}）。同じ問題での比較になっていません。`);
  const limit = differing(runs, (r) => r.config.limit);
  if (limit) warnings.push(`比較の前提が違います: limit が run ごとに異なります（${limit}）。問題数が違うので、率のばらつきの大きさが違います。`);
  const runCount = differing(runs, (r) => r.config.runs);
  if (runCount) warnings.push(`比較の前提が違います: runs が run ごとに異なります（${runCount}）。同じ問題を流した回数が違います（問題そのものは同じでありえます）。`);
  const version = differing(runs, (r) => r.schemaVersion);
  if (version) warnings.push(`run.json の版が run ごとに異なります（${version}）。`);

  const commits = new Set(runs.map((r) => r.config.gitCommit ?? '—'));
  if (commits.size > 1) warnings.push('コミットが run ごとに異なります（プロンプトや route が変わっている可能性があります）。');
  if (runs.some((r) => r.schemaVersion !== RUN_JSON_SCHEMA_VERSION)) {
    warnings.push(`run.json の版が ${RUN_JSON_SCHEMA_VERSION} でない run があります（費用の列などが表示できないことがあります）。`);
  }
  for (const r of runs) {
    if (r.aborted) warnings.push(`${columnName(r)} は中止された run です（${r.aborted}）。`);
    if (r.config.fakeProvider) warnings.push(`${columnName(r)} は偽の provider での run です。`);
    const source = r.config.price?.source;
    if (source !== 'table') {
      warnings.push(
        source === 'env'
          ? `${columnName(r)} の単価の出典は env です（単価表に無いモデルで、LLM_PRICE_* の単価を使っています）。`
          : source === 'unknown'
            ? `${columnName(r)} の単価の出典は不明です（単価表に無いモデルで、費用を出していません）。`
            : `${columnName(r)} の単価の出典は ${String(source)} です（単価表の値ではありません）。`,
      );
    }
  }
  return warnings;
}

export function columnName(run: RunJson): string {
  const base = `${run.config.provider} / ${run.config.model} / ef-${run.config.effort}`;
  // --label に改行が入っても、警告の箇条書きや表の見出しが崩れないよう 1 行にする
  return run.config.label ? `${run.config.label.replace(/\r\n|\r|\n/g, ' ')}（${base}）` : base;
}

/** 表のセル: 改行（CR / LF）を空白に置き換え、| をエスケープする。 */
export function escapeCell(text: string): string {
  return text.replace(/\r\n|\r|\n/g, ' ').replace(/\|/g, '\\|');
}

export function buildCompareMarkdown(loaded: readonly LoadedRun[], options: { generatedAt?: Date } = {}): string {
  if (loaded.length === 0) throw new Error('比較する run がありません');
  const runs = loaded.map((l) => l.run);
  const warnings = comparisonWarnings(runs);
  const row = (name: string, cell: (r: RunJson) => string) =>
    `| ${name} | ${runs.map((r) => escapeCell(cell(r))).join(' | ')} |`;

  const lines: string[] = [];
  lines.push('# eval-chat: 比較', '');
  lines.push(`作成: ${(options.generatedAt ?? new Date()).toISOString()}。数値の横並びだけで、合否・採用の判定はしない。`, '');
  if (warnings.length > 0) {
    lines.push('## 警告', '');
    for (const w of warnings) lines.push(`- ${w}`);
    lines.push('');
  }
  lines.push(
    `| 項目 | ${runs.map((r) => escapeCell(columnName(r))).join(' | ')} |`,
    `|---|${runs.map(() => '---').join('|')}|`,
    row('runId', (r) => r.runId),
    row('チャット数（問 × 回）', (r) => `${r.metrics.chats}（${r.config.selectedCount} × ${r.config.runs}）`),
    row('日本語入力で英語回答でなかった率', (r) => fmtRatio(r.metrics.jaNotEnglish)),
    row('Stage1 が最寄り上位 1 件を落とさなかった率', (r) => fmtRatio(r.metrics.stage1Recall)),
    row('Stage2 のピン先頭一致率', (r) => fmtRatio(r.metrics.pinHead)),
    row('スキーマ適合かつ finish=stop の率', (r) => fmtRatio(r.metrics.schemaStop)),
    row('該当なしの正答率', (r) => fmtRatio(r.metrics.noneCorrect)),
    ...QUESTION_KIND_METRIC_ROWS.map(([label, key]) => row(label, (r) => fmtQuestionKind(r.metrics, key))),
    row(NON_PLACE_PINNED_LABEL, (r) => fmtNonPlacePinned(r.metrics)),
    row('refusal（チャット。sensitive / その他）', (r) => `${r.metrics.refusals.chats}（${r.metrics.refusals.sensitiveChats} / ${r.metrics.refusals.otherChats}）`),
    row('HTTP 200 以外', (r) => String(r.metrics.httpErrors)),
    ...FACT_METRIC_ROWS.map(([label, get]) => row(label, (r) => fmtFact(r.metrics, get))),
    ...FOREIGN_METRIC_ROWS.map(([label, key]) => row(label, (r) => fmtForeign(r.metrics, key))),
    row('遅延 chat p50 / p95（ms）', (r) => fmtLatency(r.latency.chat)),
    row('遅延 Stage1 p50 / p95（ms）', (r) => fmtLatency(r.latency.stage1)),
    row('遅延 Stage2 p50 / p95（ms）', (r) => fmtLatency(r.latency.stage2)),
    row('usage 平均 / chat: 入力', (r) => fmtTokens(r.usage.perChat.inputTokens)),
    row('usage 平均 / chat: キャッシュ読み', (r) => fmtTokens(r.usage.perChat.cachedInputTokens)),
    row('usage 平均 / chat: キャッシュ書き', (r) => fmtTokens(r.usage.perChat.cacheWriteInputTokens)),
    row('usage 平均 / chat: 出力', (r) => fmtTokens(r.usage.perChat.outputTokens)),
    row('usage 平均 / chat: 推論', (r) => fmtTokens(r.usage.perChat.reasoningTokens)),
    row(`費用 / chat: ${COST_LABELS.measured}`, (r) => fmtCostPair(r.cost, 'measured')),
    row(`費用 / chat: ${COST_LABELS.uncached}`, (r) => fmtCostPair(r.cost, 'uncached')),
    row('費用 run 合計（実測）', (r) => fmtTotalUsd(r.cost, 'measured')),
    row('単価の出典', (r) => r.config.price.source),
    row('接続先', (r) => r.config.endpoint ?? '—'),
    '',
    ...COST_NOTES.map((n) => `- ${n}`),
    '',
    '## run のディレクトリ',
    '',
    ...loaded.map((l) => `- ${columnName(l.run)}: ${l.dir}`),
    '',
  );
  return lines.join('\n');
}
