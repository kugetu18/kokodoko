import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCompareMarkdown, comparisonWarnings, escapeCell, loadRun } from './compare';
import type { Ratio } from './grade';
import { RUN_JSON_SCHEMA_VERSION, type RunJson } from './report';

const r = (num: number, den: number): Ratio => ({ num, den, rate: den > 0 ? num / den : null });
const latency = { n: 1, p50: 100, p95: 200, mean: 120 };
const usage = { n: 1, inputTokens: 1000, cachedInputTokens: 800, cacheWriteInputTokens: 0, outputTokens: 50, reasoningTokens: 0, totalTokens: 1050 };

interface RunOverrides {
  provider?: string; model?: string; label?: string | null; dataHash?: string; known?: boolean;
  limit?: number | 'all'; runs?: number; seed?: number; questionsHash?: string; selectionHash?: string;
  priceSource?: RunJson['config']['price']['source'];
  effort?: string;
}

function makeRun(overrides: RunOverrides = {}): RunJson {
  const known = overrides.known ?? true;
  const priceSource = overrides.priceSource ?? (known ? 'table' : 'unknown');
  return {
    schemaVersion: RUN_JSON_SCHEMA_VERSION,
    runId: `20261014T000000Z_${overrides.provider ?? 'anthropic'}_${overrides.model ?? 'claude-haiku-5-5'}_ef-low_s1`,
    config: {
      provider: overrides.provider ?? 'anthropic', model: overrides.model ?? 'claude-haiku-5-5', effort: overrides.effort ?? 'low',
      seed: overrides.seed ?? 1, limit: overrides.limit ?? 40, runs: overrides.runs ?? 1,
      label: overrides.label ?? null, spotCount: 240, chatsPerMinute: 12, concurrency: 2, fakeProvider: false, endpoint: 'SDK の既定',
      startedAt: 's', finishedAt: 'f', gitCommit: 'abc', dataHash: overrides.dataHash ?? 'd'.repeat(64),
      questionsHash: overrides.questionsHash ?? 'q'.repeat(64),
      questionCount: 320, selectionHash: overrides.selectionHash ?? 's'.repeat(64), selectedCount: 40,
      price: { source: priceSource, name: null, perMUsd: known ? { inputPerMUsd: 0.1, outputPerMUsd: 0.5 } : null, usdJpy: 150 },
    },
    metrics: {
      chats: 40, httpErrors: 1, jaNotEnglish: r(35, 36), jaAnswerLanguages: { ja: 35, en: 1, zh: 0, ko: 0, mixed: 0, unknown: 0 },
      stage1Recall: r(33, 34), pinHead: r(30, 34), schemaStop: r(79, 80), noneCorrect: r(4, 4),
      refusals: { calls: 1, chats: 1, sensitiveChats: 1, otherChats: 0 },
      byCategory: {} as RunJson['metrics']['byCategory'],
      reference: { singleOnePin: r(1, 1), multipleCountInRange: r(1, 1), multilingualLangMatch: r(1, 1), ambiguousAccepted: r(1, 1), compoundNeedsKnowledge: r(1, 1), compoundHead: r(1, 1) },
    },
    latency: { chat: latency, stage1: latency, stage2: latency },
    usage: { perChat: usage, stage1: usage, stage2: usage, reasoningIncludedInOutput: true, stage1CachedRatio: 0.8 },
    cost: {
      known, priceSource, priceName: null, price: null, usdJpy: 150, chatsCounted: known ? 40 : 0,
      perChatUsd: known ? { measured: 0.0004, uncached: 0.0012 } : null,
      perChatJpy: known ? { measured: 0.06, uncached: 0.18 } : null,
      totalUsd: known ? { measured: 0.016, uncached: 0.048 } : null,
    },
    failures: [],
    aborted: null,
  };
}

describe('buildCompareMarkdown', () => {
  it('2 つ以上の run を、行が指標・列が run の表にする（判定はしない）', () => {
    const md = buildCompareMarkdown(
      [
        { dir: '/a', run: makeRun({ provider: 'gemini', model: 'gemini-3.5-flash-lite' }) },
        { dir: '/b', run: makeRun({ label: 'H1' }) },
      ],
      { generatedAt: new Date('2026-10-14T00:00:00Z') },
    );
    expect(md).toContain('| 項目 | gemini / gemini-3.5-flash-lite / ef-low | H1（anthropic / claude-haiku-5-5 / ef-low） |');
    expect(md).toContain('| Stage2 のピン先頭一致率 | 88.2%（30/34） | 88.2%（30/34） |');
    expect(md).toContain('$0.000400（¥0.060）');
    expect(md).toContain('| 費用 / chat: キャッシュ無し換算（入力の全量を入力単価で。書き込みの割増は含まない） | $0.001200（¥0.180） | $0.001200（¥0.180） |');
    expect(md).not.toContain('命中 0%');
    expect(md).toContain('Gemini の Context Cache の作成・保存費用は usage に出ないので含まれない');
    expect(md).not.toContain('## 警告');
    expect(md).not.toContain('採用候補');
  });

  it('質問の種類の判定の指標が無い古い run と並べても作れる（その列は「—」）', () => {
    const current = makeRun({ label: 'new' });
    current.metrics.questionKind = { all: r(3, 4), place: r(2, 2), info: r(1, 2), other: r(0, 0) };
    current.metrics.reference.nonPlacePinned = r(1, 8);
    const zero = { any: r(0, 4), time: r(0, 4), price: r(0, 4), free: r(0, 4), distance: r(0, 4), internalIds: r(0, 4) };
    current.metrics.facts = {
      raw: { ...zero, any: r(1, 4), time: r(1, 4) },
      visible: zero,
      grounded: { rawFound: r(2, 2), visibleFound: r(1, 2), lost: r(1, 2), rawUngrounded: r(0, 2), visibleUngrounded: r(0, 2) },
    };
    const md = buildCompareMarkdown([
      { dir: '/a', run: makeRun({ label: 'old' }) },
      { dir: '/b', run: current },
    ]);
    const missing = '—（この版の run.json に無い）';
    for (const [label, cell] of [
      ['質問の種類の判定が合った率', '75.0%（3/4）'],
      ['　同（正解が place のチャットだけ）', '100.0%（2/2）'],
      ['　同（正解が info のチャットだけ）', '50.0%（1/2）'],
      ['　同（正解が other のチャットだけ）', '—（0 件）'],
      ['場所を聞かない質問で、通常のピンが立った率', '12.5%（1/8）'],
    ]) {
      expect(md).toContain(['', label, missing, cell, ''].join(' | ').trim());
    }
    // データに無い時間・料金の指標も、無い run の列は「—」
    expect(md).toContain(`| データに無い時刻・金額・無料を答えた率（AI の生の答え） | ${missing} | 25.0%（1/4） |`);
    expect(md).toContain(`| データに無い時刻・金額・無料を答えた率（来館者に見えた答え） | ${missing} | 0.0%（0/4） |`);
    expect(md).toContain(`同（AI は正しく答えたのに、後検査で消えた率） | ${missing} | 50.0%（1/2） |`);
    // 指標が無いことだけでは、版の違いの警告を出さない
    expect(md).not.toContain('## 警告');
  });

  it('単価表に無いモデルの run は「不明」と出し、出典が table 以外の run に警告を出す', () => {
    const runs = [makeRun(), makeRun({ model: 'mystery', known: false }), makeRun({ model: 'custom', priceSource: 'env' })];
    const md = buildCompareMarkdown(runs.map((run, i) => ({ dir: `/${i}`, run })));
    expect(md).toContain('不明（単価表に無いモデル）');
    expect(comparisonWarnings(runs)).toEqual([
      'anthropic / mystery / ef-low の単価の出典は不明です（単価表に無いモデルで、費用を出していません）。',
      'anthropic / custom / ef-low の単価の出典は env です（単価表に無いモデルで、LLM_PRICE_* の単価を使っています）。',
    ]);
    // 古い版の出典（table+env）も table 以外として警告する
    const old = makeRun();
    (old.config.price as { source: string }).source = 'table+env';
    expect(comparisonWarnings([makeRun(), old])).toEqual([expect.stringContaining('単価の出典は table+env です')]);
  });

  it('ハッシュが一致しなければ警告を出す（集計はする）', () => {
    const runs = [makeRun(), makeRun({ dataHash: 'x'.repeat(64), model: 'claude-sonnet-5-5' })];
    expect(comparisonWarnings(runs)).toEqual([expect.stringContaining('データのハッシュが run ごとに異なります')]);
    expect(comparisonWarnings(runs)[0]).toContain('別のデータ');
    const md = buildCompareMarkdown(runs.map((run, i) => ({ dir: `/${i}`, run })));
    expect(md).toContain('## 警告');
    expect(md).toContain('| 日本語入力で英語回答でなかった率 |');
  });

  it('警告は項目別: 問題のハッシュ・seed は「同じ問題ではない」、runs・limit は「比較の前提が違う」', () => {
    const questions = comparisonWarnings([makeRun(), makeRun({ questionsHash: 'z'.repeat(64) })]);
    expect(questions).toEqual([expect.stringMatching(/^問題セットのハッシュが run ごとに異なります.*同じ問題での比較になっていません。$/)]);

    const seed = comparisonWarnings([makeRun(), makeRun({ seed: 2 })]);
    expect(seed).toEqual([expect.stringMatching(/^seed が run ごとに異なります（.*: 1、.*: 2）。データと問題が別のものになります。$/)]);

    // runs だけが違う: 問題は同じなので「同じ問題での比較になっていません」とは言わない
    const runsOnly = comparisonWarnings([makeRun(), makeRun({ runs: 3 })]);
    expect(runsOnly).toEqual([expect.stringMatching(/^比較の前提が違います: runs が run ごとに異なります/)]);
    expect(runsOnly.join('')).not.toContain('同じ問題での比較になっていません');

    const limit = comparisonWarnings([makeRun(), makeRun({ limit: 'all', selectionHash: 't'.repeat(64) })]);
    expect(limit).toHaveLength(2);
    expect(limit[0]).toMatch(/^抜き出した問題のハッシュが run ごとに異なります/);
    expect(limit[1]).toMatch(/^比較の前提が違います: limit が run ごとに異なります（.*: 40、.*: all）/);
  });

  it('セルの改行は空白に置き換え、| はエスケープする（--label に改行があっても表が崩れない）', () => {
    expect(escapeCell('a|b\nc\r\nd\re')).toBe('a\\|b c d e');
    const md = buildCompareMarkdown([
      { dir: '/a', run: makeRun({ label: 'H1\n2 行目|x' }) },
      { dir: '/b', run: makeRun({ label: 'H2', runs: 2 }) },
    ]);
    expect(md).toContain('| 項目 | H1 2 行目\\|x（anthropic / claude-haiku-5-5 / ef-low） | H2（anthropic / claude-haiku-5-5 / ef-low） |');
    for (const line of md.split('\n').filter((l) => l.startsWith('- '))) expect(line).not.toMatch(/\r/);
    expect(md).not.toContain('H1\n');
  });

  it("過去の run の effort が 'model-default' でも読めて、列の見出しに文字列として出る", () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-compare-'));
    writeFileSync(join(dir, 'run.json'), JSON.stringify(makeRun({ effort: 'model-default' })));
    const past = loadRun(dir);
    expect(past.run.config.effort).toBe('model-default');
    const md = buildCompareMarkdown([past, { dir: '/b', run: makeRun() }]);
    expect(md).toContain(
      '| 項目 | anthropic / claude-haiku-5-5 / ef-model-default | anthropic / claude-haiku-5-5 / ef-low |',
    );
    expect(md).not.toContain('## 警告');
  });
});

describe('loadRun', () => {
  it('ディレクトリでも run.json のパスでも読める。run.json でなければ throw', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-compare-'));
    writeFileSync(join(dir, 'run.json'), JSON.stringify(makeRun()));
    expect(loadRun(dir).run.config.model).toBe('claude-haiku-5-5');
    expect(loadRun(join(dir, 'run.json')).dir).toBe(join(dir, 'run.json'));
    const bad = join(dir, 'bad');
    mkdirSync(bad);
    writeFileSync(join(bad, 'run.json'), '{}');
    expect(() => loadRun(bad)).toThrow(/run.json ではありません/);
  });
});
