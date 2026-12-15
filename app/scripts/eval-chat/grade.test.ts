import { describe, expect, it } from 'vitest';
import type { TokenUsage } from '@/lib/llm/types';
import { aggregate, gradeChat, percentile, ratio, type ChatRecord } from './grade';
import type { Expectation } from './groundTruth';
import type { ResolvedPrice } from './prices';
import type { EvalQuestion } from './questions';
import type { RecordedCall } from './recordingProvider';

const context = {
  validSpotIds: new Set(['a', 'b', 'c', 'd', 'fb']),
  fallbackSpotId: 'fb',
  properNames: ['Moonlight Café'],
};
const pins = (ordered: string[]): Expectation => ({ kind: 'pins', ordered, expectedHead: ordered[0] ?? null, acceptable: ordered });
const question = (extra: Partial<EvalQuestion> = {}): EvalQuestion => ({
  id: 'q1', category: 'single', lang: 'ja', anchorId: 'p', text: '?', target: { kind: 'label', label: 'トイレ' }, gated: true, tags: [], ...extra,
});
const usage = (extra: Partial<TokenUsage> = {}): TokenUsage => ({
  inputTokens: 1000, outputTokens: 100, reasoningTokens: 0, toolInputTokens: 0, cachedInputTokens: 0, totalTokens: 1100, ...extra,
});
const call = (stage: 'stage1' | 'stage2', value: unknown, extra: Partial<RecordedCall> = {}): RecordedCall => ({
  stage, text: typeof value === 'string' ? value : JSON.stringify(value), finishReason: 'stop', usage: usage(), prefixCache: null, latencyMs: 100, ...extra,
});
const record = (spotIds: string[], options: { stage1?: string[]; text?: string; status?: number; calls?: RecordedCall[]; fallbackSpotId?: string } = {}): ChatRecord => ({
  questionId: 'q1',
  run: 1,
  attempts: 1,
  status: options.status ?? 200,
  body: options.status && options.status !== 200
    ? { success: false, error: '失敗' }
    : { success: true, text: options.text ?? 'ご案内します。', spotIds, ...(options.fallbackSpotId ? { fallbackSpotId: options.fallbackSpotId } : {}) },
  latencyMs: 300,
  calls: options.calls ?? [
    call('stage1', { spotIds: options.stage1 ?? ['a', 'b', 'c'], needsKnowledge: false }),
    call('stage2', { text: options.text ?? 'ご案内します。', spots: spotIds.map((id) => ({ id, name: id })) }),
  ],
});

describe('gradeChat: Stage1 と先頭一致', () => {
  it('単数: 先頭一致・不一致・空', () => {
    expect(gradeChat(record(['a']), question(), pins(['a', 'b']), context).pinHead).toBe(true);
    expect(gradeChat(record(['b']), question(), pins(['a', 'b']), context).pinHead).toBe(false);
    expect(gradeChat(record([]), question(), pins(['a', 'b']), context).pinHead).toBe(false);
  });

  it('Stage1 は実在 ID に絞った後に正解の先頭を含めば成功', () => {
    expect(gradeChat(record(['a'], { stage1: ['x', 'a'] }), question(), pins(['a']), context).stage1Recall).toBe(true);
    expect(gradeChat(record(['a'], { stage1: ['b', 'c'] }), question(), pins(['a']), context).stage1Recall).toBe(false);
  });

  it('複数: 先頭からの連続 N 件なら成功、中抜き・末尾優先・空・正解より長いは失敗', () => {
    const multi = question({ category: 'multiple' });
    const e = pins(['a', 'b', 'c']);
    expect(gradeChat(record(['a', 'b']), multi, e, context).pinHead).toBe(true);
    expect(gradeChat(record(['a', 'b', 'c']), multi, e, context).pinHead).toBe(true);
    expect(gradeChat(record(['a', 'c']), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record(['c']), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record([]), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record(['a', 'b', 'c', 'd']), multi, e, context).pinHead).toBe(false);
  });

  it('gated でない問題は対象外（null）', () => {
    const g = gradeChat(record(['a']), question({ category: 'ambiguous', gated: false, target: { kind: 'accept', labels: ['x'] } }), { kind: 'accept', ordered: [], expectedHead: null, acceptable: ['a'] }, context);
    expect(g.pinHead).toBeNull();
    expect(g.stage1Recall).toBeNull();
    expect(g.reference.ambiguousAccepted).toBe(true);
  });
});

describe('gradeChat: スキーマ・finish・HTTP', () => {
  it('両方の呼び出しが stop かつ適合なら [true, true]', () => {
    expect(gradeChat(record(['a']), question(), pins(['a']), context).schemaStop).toEqual([true, true]);
  });

  it.each([
    ['finish=max_tokens', [call('stage1', { spotIds: [], needsKnowledge: false }, { finishReason: 'max_tokens' }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['finish=safety', [call('stage1', { spotIds: [], needsKnowledge: false }), call('stage2', { text: 'x', spots: [] }, { finishReason: 'safety' })], [true, false]],
    ['JSON の破損', [call('stage1', '{"spotIds":'), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['余分なキー', [call('stage1', { spotIds: [], needsKnowledge: false, why: 'x' }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['欠けたキー', [call('stage1', { spotIds: [] }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['型違い', [call('stage1', { spotIds: [], needsKnowledge: false }), call('stage2', { text: 1, spots: [] })], [true, false]],
  ] as const)('%s は失敗', (_label, calls, expected) => {
    expect(gradeChat(record([], { calls: [...calls] }), question(), pins(['a']), context).schemaStop).toEqual(expected);
  });

  it('500 で Stage2 が呼ばれていなければ Stage2 は失敗、先頭一致も失敗、言語は数えない', () => {
    const g = gradeChat(
      record([], { status: 500, calls: [call('stage1', { spotIds: ['a'], needsKnowledge: false })] }),
      question(), pins(['a']), context,
    );
    expect(g.schemaStop).toEqual([true, false]);
    expect(g.pinHead).toBe(false);
    expect(g.stage1Recall).toBe(true);
    expect(g.jaNotEnglish).toBeNull();
    expect(g.reasons[0]).toContain('HTTP 500');
  });

  it('refusal（finish=safety）を数える', () => {
    const calls = [call('stage1', { spotIds: [], needsKnowledge: false }, { finishReason: 'safety' })];
    expect(gradeChat(record([], { status: 500, calls }), question(), pins(['a']), context).refusal).toBe(true);
  });
});

describe('gradeChat: 言語・該当なし', () => {
  it('日本語入力への英語回答は jaNotEnglish=false。英語名を含む日本語回答は true', () => {
    expect(gradeChat(record(['a'], { text: 'The nearest restroom is here.' }), question(), pins(['a']), context).jaNotEnglish).toBe(false);
    expect(gradeChat(record(['a'], { text: 'Moonlight Café をご案内します。' }), question(), pins(['a']), context).jaNotEnglish).toBe(true);
    expect(gradeChat(record(['a'], { text: 'Go here.' }), question({ lang: 'en', category: 'multilingual' }), pins(['a']), context).jaNotEnglish).toBeNull();
  });

  it('該当なし: ピンが空なら正答（fallbackSpotId はエリアの値なら可）', () => {
    const none = question({ category: 'none', gated: false, target: { kind: 'none' } });
    const e: Expectation = { kind: 'none', ordered: [], expectedHead: null, acceptable: [] };
    expect(gradeChat(record([]), none, e, context).noneCorrect).toBe(true);
    expect(gradeChat(record([], { fallbackSpotId: 'fb' }), none, e, context).noneCorrect).toBe(true);
    expect(gradeChat(record(['a']), none, e, context).noneCorrect).toBe(false);
    expect(gradeChat(record([], { fallbackSpotId: 'zz' }), none, e, context).noneCorrect).toBe(false);
  });
});

describe('aggregate', () => {
  const price: ResolvedPrice = { price: { inputPerMUsd: 1, outputPerMUsd: 10, cachedInputPerMUsd: 0.1 }, source: 'table', tableName: 'x', usdJpy: 100 };

  it('率・言語の内訳・refusal のタグ別・遅延・usage・費用を集計する', () => {
    const q1 = question({ id: 'q1', tags: ['sensitive'] });
    const q2 = question({ id: 'q2' });
    const questions = new Map([['q1', q1], ['q2', q2]]);
    const r1 = record(['a']);
    const r2: ChatRecord = {
      ...record(['b'], { text: 'English answer only.' }),
      questionId: 'q2',
      calls: [
        call('stage1', { spotIds: ['a'], needsKnowledge: false }, { finishReason: 'safety', usage: usage({ cachedInputTokens: 500 }) }),
        call('stage2', { text: 'English answer only.', spots: [{ id: 'b', name: 'b' }] }),
      ],
    };
    const r1Refused: ChatRecord = { ...r1, calls: [r1.calls[0], { ...r1.calls[1], finishReason: 'safety' }] };
    const grades = [
      gradeChat(r1Refused, q1, pins(['a']), context),
      gradeChat(r2, q2, pins(['a']), context),
    ];
    const agg = aggregate([r1Refused, r2], grades, questions, price);
    expect(agg.metrics.pinHead).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(agg.metrics.jaNotEnglish).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(agg.metrics.jaAnswerLanguages.en).toBe(1);
    expect(agg.metrics.schemaStop).toEqual({ num: 2, den: 4, rate: 0.5 });
    expect(agg.metrics.refusals).toEqual({ calls: 2, chats: 2, sensitiveChats: 1, otherChats: 1 });
    expect(agg.metrics.noneCorrect.rate).toBeNull();
    expect(agg.latency.chat).toMatchObject({ n: 2, p50: 300, p95: 300 });
    expect(agg.usage.perChat.inputTokens).toBe(2000);
    expect(agg.usage.stage1CachedRatio).toBe(0.25);
    // 1 呼び出し: 入力 1000 × $1 + 出力 100 × $10 = $0.002（キャッシュ読み 500 の呼び出しは 500×1 + 500×0.1 + 1000 = 1550）
    expect(agg.cost.perChatUsd?.uncached).toBeCloseTo(0.004, 10);
    expect(agg.cost.perChatUsd?.measured).toBeCloseTo((0.004 + 0.003550) / 2, 10);
    expect(agg.cost.perChatJpy?.uncached).toBeCloseTo(0.4, 10);
    expect(agg.failures).toHaveLength(2);
  });

  it('再実行の前の試行の呼び出しも usage と費用に合算し、採点と遅延は最後の試行で行う', () => {
    const q = question();
    const last = record(['a']);
    const retried: ChatRecord = {
      ...last,
      attempts: 2,
      priorAttempts: [{ status: 500, latencyMs: 50, calls: [call('stage1', { spotIds: ['a'], needsKnowledge: false }, { latencyMs: 999 }), { ...call('stage2', ''), text: null, usage: null, finishReason: null, error: { message: 'x', kind: 'rate_limit', status: 429 } }] }],
    };
    const grade = gradeChat(retried, q, pins(['a']), context);
    expect(grade.pinHead).toBe(true);
    expect(grade.schemaStop).toEqual([true, true]);
    const agg = aggregate([retried], [grade], new Map([['q1', q]]), price);
    // 1 回目の Stage1（$0.002）＋ 2 回目の Stage1・Stage2（$0.004）
    expect(agg.cost.totalUsd?.uncached).toBeCloseTo(0.006, 10);
    expect(agg.cost.chatsCounted).toBe(1);
    expect(agg.usage.perChat.inputTokens).toBe(3000);
    expect(agg.usage.stage1.n).toBe(2);
    expect(agg.latency.stage1).toMatchObject({ n: 1, p50: 100 });
  });

  it('単価が不明なら費用は known=false', () => {
    const agg = aggregate([record(['a'])], [gradeChat(record(['a']), question(), pins(['a']), context)], new Map([['q1', question()]]), { price: null, source: 'unknown', tableName: null, usdJpy: 150 });
    expect(agg.cost.known).toBe(false);
    expect(agg.cost.perChatUsd).toBeNull();
  });
});

describe('ratio / percentile', () => {
  it('null を母数から外す。0 件の率は null', () => {
    expect(ratio([true, false, null])).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(ratio([null])).toEqual({ num: 0, den: 0, rate: null });
  });

  it('最近順位法', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(10);
    expect(percentile(values, 95)).toBe(19);
    expect(percentile([], 50)).toBeNull();
  });
});
