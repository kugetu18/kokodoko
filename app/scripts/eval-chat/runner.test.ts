// 結合（offline）: 偽の provider で route の POST を本当に通し、run.json・summary.md・compare.md を作る。
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { __resetChatRequestGuardForTest } from '@/lib/chat/requestGuard';
import { jsonResult } from '@/lib/llm/fake';
import { getLlmProvider } from '@/lib/llm';
import { LlmProviderError } from '@/lib/llm/errors';
import type { GenerateRequest, LlmProvider } from '@/lib/llm/types';
import { buildCompareMarkdown, loadRun } from './compare';
import { ANCHORS } from './dataset';
import { createOracleFakeProvider } from './fakeProvider';
import { estimateCallCostUsd, resolvePrice } from './prices';
import type { RateLimiter } from './rateLimiter';
import { stageOf, type RecordedCall } from './recordingProvider';
import { RUN_JSON_SCHEMA_VERSION, buildSummaryMarkdown, writeCompareReport, writeRunReport, type RunJson } from './report';
import { readRunConfig } from './runConfig';
import { MAX_ATTEMPTS, isRetryableCall, runEval } from './runner';
import type * as ChatRoute from '@/app/api/chat/route';

// runner が route に渡した要求を、route が本文を読む前に複製して残す（Content-Length と本文のバイト数を比べるため）
const seenRequests = vi.hoisted(() => [] as Request[]);
vi.mock('@/app/api/chat/route', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatRoute>();
  return {
    ...actual,
    POST: (request: NextRequest) => {
      seenRequests.push(request.clone());
      return actual.POST(request);
    },
  };
});

// 評価の子プロセスと同じく chat の来館者ごとの回数の制限を外す（cli の buildChildEnv が未設定なら '0' を入れる）。
// 制限器はプロセスで 1 つなので、テストごとに作り直して env の値を読ませる。
beforeEach(() => {
  seenRequests.length = 0;
  vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '0');
  vi.stubEnv('CHAT_RATE_LIMIT_PER_DAY', '0');
  __resetChatRequestGuardForTest();
});

const outBase = mkdtempSync(join(tmpdir(), 'eval-chat-'));

function config(env: Record<string, string>, seconds: number) {
  return readRunConfig(
    { EVAL_LIMIT: '3', EVAL_RUNS: '1', EVAL_OUT_DIR: outBase, EVAL_CHATS_PER_MINUTE: '1000', EVAL_CONCURRENCY: '2', ...env },
    new Date(Date.UTC(2026, 9, 14, 0, 0, seconds)),
    '/unused',
  );
}

/** 正解どおりに答えるが、Stage2 の回答を英語にする provider。 */
function englishAnswers(): LlmProvider {
  const oracle = createOracleFakeProvider();
  return {
    async generate(request: GenerateRequest) {
      const result = await oracle.generate(request);
      if (stageOf(request) !== 'stage2') return result;
      const parsed = JSON.parse(result.text) as { spots: unknown[] };
      return jsonResult({ text: 'Here is the place you are looking for.', spots: parsed.spots }, result.usage ?? {});
    },
  };
}


describe('runEval（偽の provider、--limit 3 --runs 1 相当）', () => {
  it('正解どおりの provider: 指標はすべて 100%、run.json と summary.md ができ、2 run から compare.md ができる', async () => {
    const c1 = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', LLM_EFFORT: 'low', EVAL_FAKE_PROVIDER: '1' }, 1);
    const result = await runEval(c1, { env: {} });
    expect(result.records).toHaveLength(3);
    expect(result.records.every((r) => r.status === 200)).toBe(true);
    const m = result.aggregate.metrics;
    expect(m.jaNotEnglish.rate).toBe(1);
    expect(m.stage1Recall).toEqual({ num: 3, den: 3, rate: 1 });
    expect(m.pinHead.rate).toBe(1);
    expect(m.schemaStop).toEqual({ num: 6, den: 6, rate: 1 });
    expect(m.questionKind?.all).toEqual({ num: 3, den: 3, rate: 1 });
    expect(result.aggregate.cost.known).toBe(true);
    expect(result.aggregate.cost.perChatUsd?.measured).toBeGreaterThan(0);
    expect(result.logs.some((l) => l.includes('"event":"chat.stage2"'))).toBe(true);

    const w1 = writeRunReport(c1.outDir, result);
    expect(existsSync(w1.runJson)).toBe(true);
    expect(existsSync(w1.callsJsonl)).toBe(true);
    expect(readFileSync(w1.callsJsonl, 'utf8').trim().split('\n')).toHaveLength(3);
    const run1 = JSON.parse(readFileSync(w1.runJson, 'utf8')) as RunJson;
    expect(run1.runId).toBe('20261014T000001Z_anthropic_claude-haiku-5-5_ef-low_s20261001');
    expect(run1.config).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low', limit: 3, runs: 1, selectedCount: 3 });
    expect(run1.config.dataHash).toMatch(/^[0-9a-f]{64}$/);
    expect(run1.schemaVersion).toBe(RUN_JSON_SCHEMA_VERSION);
    expect(run1.config.price.source).toBe('table');
    expect(run1.config.endpoint).toBe('偽の provider（通信しない）');
    expect(run1.cost.perChatUsd).toEqual({ measured: expect.any(Number), uncached: expect.any(Number) });
    expect(readFileSync(w1.summaryMd, 'utf8')).toContain('| Stage2 のピン先頭一致率 | 100.0%（3/3） |');

    // 2 本目: 英語で答える provider、単価表に無いモデル
    const c2 = config({ LLM_PROVIDER: 'openai', LLM_MODEL: 'mystery-model', EVAL_LABEL: 'EN' }, 2);
    const result2 = await runEval(c2, { createProvider: englishAnswers, env: {} });
    expect(result2.aggregate.metrics.jaNotEnglish).toEqual({ num: 0, den: 3, rate: 0 });
    expect(result2.aggregate.metrics.pinHead.rate).toBe(1);
    expect(result2.aggregate.cost.known).toBe(false);
    const w2 = writeRunReport(c2.outDir, result2);

    const md = buildCompareMarkdown([loadRun(w1.dir), loadRun(w2.dir)]);
    const path = writeCompareReport(join(outBase, 'cmp'), md);
    const written = readFileSync(path, 'utf8');
    expect(written).toContain('| 日本語入力で英語回答でなかった率 | 100.0%（3/3） | 0.0%（0/3） |');
    expect(written).toContain('不明（単価表に無いモデル）');
    expect(run1.config.effort).toBe('low');
    expect(JSON.parse(readFileSync(w2.runJson, 'utf8')).runId).toBe('20261014T000002Z_openai_mystery-model_ef-none_s20261001');
    expect(written).not.toContain('ハッシュが run ごとに異なります');
    expect(written).toContain('は偽の provider での run です');
    expect(written).toContain('の単価の出典は不明です');
  });

  it('再実行できる例外（rate_limit）は問題単位で再実行し、設定の誤り（bad_request）は run を中止する', async () => {
    const oracle = createOracleFakeProvider();
    let failures = 1;
    const flaky: LlmProvider = {
      async generate(request) {
        if (failures-- > 0) throw new LlmProviderError({ kind: 'rate_limit', status: 429 });
        return oracle.generate(request);
      },
    };
    const c = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_LIMIT: '1', EVAL_CONCURRENCY: '1' }, 3);
    const retried = await runEval(c, { createProvider: () => flaky, env: {}, sleep: async () => undefined });
    expect(retried.records[0]).toMatchObject({ status: 200, attempts: 2 });

    const broken: LlmProvider = {
      async generate() {
        throw new LlmProviderError({ kind: 'bad_request', status: 400 });
      },
    };
    const c2 = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_LIMIT: '5', EVAL_CONCURRENCY: '1' }, 4);
    const aborted = await runEval(c2, { createProvider: () => broken, env: {} });
    expect(aborted.aborted).toContain('bad_request');
    expect(aborted.records).toHaveLength(1);
    expect(aborted.aggregate.metrics.httpErrors).toBe(1);
  });

  it('再実行のたびに limiter の枠を取り直し、1 回目の試行の usage も費用と usage に含める（採点は最後の試行）', async () => {
    const countingLimiter = (): RateLimiter & { runs: number } => {
      const limiter = {
        runs: 0,
        async run<T>(task: () => Promise<T>): Promise<T> {
          limiter.runs++;
          return task();
        },
      };
      return limiter;
    };
    const c = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_LIMIT: '1', EVAL_CONCURRENCY: '1' }, 6);

    // 基準: 失敗しない
    const baseLimiter = countingLimiter();
    const base = await runEval(c, { createProvider: createOracleFakeProvider, env: {}, rateLimiter: baseLimiter });
    expect(baseLimiter.runs).toBe(1);

    // Stage1 は成功し、1 回目の Stage2 だけ 429
    const oracle = createOracleFakeProvider();
    let stage2Failures = 1;
    const flaky: LlmProvider = {
      async generate(request) {
        if (stageOf(request) === 'stage2' && stage2Failures-- > 0) throw new LlmProviderError({ kind: 'rate_limit', status: 429 });
        return oracle.generate(request);
      },
    };
    const sleeps: number[] = [];
    const limiter = countingLimiter();
    const retried = await runEval(c, {
      createProvider: () => flaky, env: {}, rateLimiter: limiter, sleep: async (ms) => void sleeps.push(ms),
    });
    expect(limiter.runs).toBe(2);
    expect(sleeps).toEqual([2_000]);

    const record = retried.records[0];
    expect(record).toMatchObject({ status: 200, attempts: 2 });
    expect(record.priorAttempts).toHaveLength(1);
    expect(record.priorAttempts?.[0].status).toBe(500);
    expect(record.priorAttempts?.[0].calls.map((call) => [call.stage, call.error?.kind ?? 'ok'])).toEqual([['stage1', 'ok'], ['stage2', 'rate_limit']]);
    // 採点は最後の試行（成功）で行う
    expect(retried.grades[0].schemaStop).toEqual([true, true]);
    expect(retried.aggregate.metrics.httpErrors).toBe(0);

    // 費用: 基準 ＋ 1 回目の Stage1 の分
    const firstStage1 = record.priorAttempts?.[0].calls[0] as RecordedCall;
    const price = resolvePrice('claude-haiku-5-5', {}).price;
    if (!price || !firstStage1.usage) throw new Error('unreachable');
    const extra = estimateCallCostUsd(firstStage1.usage, price, 'measured');
    expect(extra).toBeGreaterThan(0);
    expect(retried.aggregate.cost.totalUsd?.measured).toBeCloseTo((base.aggregate.cost.totalUsd?.measured ?? 0) + extra, 12);
    expect(retried.aggregate.usage.perChat.inputTokens).toBe(
      (base.aggregate.usage.perChat.inputTokens ?? 0) + firstStage1.usage.inputTokens,
    );
    expect(retried.aggregate.usage.stage1.n).toBe(2);
  });

  it.each([
    ['HTTP 500（kind unknown）', { kind: 'unknown', status: 500 }],
    ['HTTP 503（kind unknown）', { kind: 'unknown', status: 503 }],
    ['接続エラー（kind unknown・status 無し）', { kind: 'unknown' }],
    ['overloaded（529）', { kind: 'overloaded', status: 529 }],
    ['timeout', { kind: 'timeout' }],
    ['rate_limit', { kind: 'rate_limit', status: 429 }],
  ] as const)('%s は問題単位で再実行する', async (_label, options) => {
    const oracle = createOracleFakeProvider();
    let failures = 1;
    const flaky: LlmProvider = {
      async generate(request) {
        if (failures-- > 0) throw new LlmProviderError(options);
        return oracle.generate(request);
      },
    };
    const c = config({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', EVAL_LIMIT: '1', EVAL_CONCURRENCY: '1' }, 7);
    const result = await runEval(c, { createProvider: () => flaky, env: {}, sleep: async () => undefined });
    expect(result.aborted).toBeNull();
    expect(result.records[0]).toMatchObject({ status: 200, attempts: 2 });
  });

  it.each([
    ['bad_request', { kind: 'bad_request', status: 400 }],
    ['quota', { kind: 'quota', status: 429 }],
    ['HTTP 401（kind unknown）', { kind: 'unknown', status: 401 }],
  ] as const)('%s は再実行せず run を中止する', async (label, options) => {
    let calls = 0;
    const broken: LlmProvider = {
      async generate() {
        calls++;
        throw new LlmProviderError(options);
      },
    };
    const c = config({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', EVAL_LIMIT: '3', EVAL_CONCURRENCY: '1' }, 8);
    const result = await runEval(c, { createProvider: () => broken, env: {}, sleep: async () => undefined });
    expect(calls).toBe(1);
    expect(result.aborted).toContain(label.startsWith('HTTP') ? 'HTTP 401' : label);
    expect(result.records).toHaveLength(1);
    expect(result.records[0].attempts).toBe(1);
  });

  it('再実行は MAX_ATTEMPTS 回まで。全試行の呼び出しを残す', async () => {
    const always: LlmProvider = {
      async generate() {
        throw new LlmProviderError({ kind: 'unknown', status: 502 });
      },
    };
    const c = config({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', EVAL_LIMIT: '1', EVAL_CONCURRENCY: '1' }, 9);
    const result = await runEval(c, { createProvider: () => always, env: {}, sleep: async () => undefined });
    expect(result.records[0]).toMatchObject({ status: 500, attempts: MAX_ATTEMPTS });
    expect(result.records[0].priorAttempts).toHaveLength(MAX_ATTEMPTS - 1);
    expect(result.aborted).toBeNull();
  });

  it('開始時に provider / model / effort と接続先を progress に 1 行出す（キーは出さない）', async () => {
    const lines: string[] = [];
    const c = readRunConfig(
      { LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', LLM_EFFORT: 'low', ANTHROPIC_BASE_URL: 'https://proxy.example.com/x',
        ANTHROPIC_API_KEY: 'sk-ant-secret', EVAL_LIMIT: '1', EVAL_OUT_DIR: outBase, EVAL_CHATS_PER_MINUTE: '1000' },
      new Date(Date.UTC(2026, 9, 14, 0, 0, 10)), '/unused',
    );
    await runEval(c, { createProvider: createOracleFakeProvider, env: {}, progress: (l) => lines.push(l) });
    expect(lines[0]).toBe('[eval] 開始: anthropic / claude-haiku-5-5 / effort low、接続先 proxy.example.com（ANTHROPIC_BASE_URL）');
    expect(lines.join('\n')).not.toContain('sk-ant');
  });

  it('偽の provider を外すと、env の LLM_PROVIDER に対応する実装を作り直して使う（前に生成した実装は捨てる。通信しない）', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    // 先に別の設定（openai）で実装を作っておく
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    const openAiFetch = vi.fn();
    vi.stubGlobal('fetch', openAiFetch);
    getLlmProvider();

    // anthropic を差し込む（cli.mjs が子プロセスの env に写すのと同じ値）
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('LLM_EFFORT', '');
    const requests: Array<{ url: string; body: { model?: string } }> = [];
    const anthropicFetch = vi.fn(async (input: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as { model?: string };
      requests.push({ url: String(input instanceof Request ? input.url : input), body });
      const text = JSON.stringify(body).includes('spotIds')
        ? '{"spotIds":[],"needsKnowledge":false,"questionKind":"place"}'
        : '{"text":"ご案内します。","spots":[]}';
      return new Response(
        JSON.stringify({
          id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
          content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', anthropicFetch);

    const c = readRunConfig({ ...process.env, EVAL_LIMIT: '1', EVAL_RUNS: '1', EVAL_OUT_DIR: outBase }, new Date(Date.UTC(2026, 9, 14, 0, 0, 5)), '/unused');
    expect(c).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'none', fakeProvider: false });
    const result = await runEval(c, { env: {} });

    expect(openAiFetch).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r.url).toContain('/v1/messages');
      expect(r.body.model).toBe('claude-haiku-5-5');
    }
    const selected = result.logs.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'llm.provider_selected');
    expect(selected).toEqual([expect.objectContaining({ provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'none' })]);
    expect(result.records[0]).toMatchObject({ status: 200 });
    expect(result.aggregate.metrics.schemaStop).toEqual({ num: 2, den: 2, rate: 1 });
  });
});

// 外国語の該当なしの記録と答えの言語を測る 30 問を、名前を挙げて流す（費用のかからない偽の provider）
describe('runEval: 外国語の該当なし・案内所の 30 問', () => {
  it('名前を挙げて limit 30 ならその 30 問だけを流し、外国語の指標を出す', async () => {
    const c = config(
      { LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite', EVAL_FAKE_PROVIDER: '1', EVAL_LIMIT: '30', EVAL_INCLUDE_ALL: 'foreignNone,foreignPlace' },
      40,
    );
    const result = await runEval(c, { env: {} });
    expect(result.selected).toHaveLength(30);
    expect(new Set(result.selected.map((q) => q.category))).toEqual(new Set(['foreignNone', 'foreignPlace']));
    expect(result.questionCount).toBe(354);
    expect(result.aggregate.metrics.questionKind?.place).toEqual({ num: 30, den: 30, rate: 1 });
    expect(result.records.every((r) => r.status === 200)).toBe(true);
    const m = result.aggregate.metrics;
    expect(m.schemaStop).toEqual({ num: 60, den: 60, rate: 1 });
    expect(m.foreign).toMatchObject({
      chats: 30,
      noneRecorded: { num: 24, den: 24 },
      noneRecordedInfoDesk: { num: 12, den: 12 },
      placeKept: { num: 6, den: 6 },
      placePinnedFallback: { num: 6, den: 6 },
      langMatch: { num: 30, den: 30 },
      fallbackCopied: { num: 0, den: 24 },
      namesVerbatim: { num: 6, den: 6 },
      fallbackResidue: { num: 0, den: 24 },
      parenEnglish: { num: 0, den: 20 },
    });
    expect(result.aggregate.failures).toEqual([]);

    const written = writeRunReport(c.outDir, result);
    const summary = readFileSync(written.summaryMd, 'utf8');
    expect(summary).toContain('## 外国語の質問（30 チャット）');
    expect(summary).toContain('| 外国語の該当なしが、該当なしと記録される形になった率 | 100.0%（24/24） |');
    const run = JSON.parse(readFileSync(written.runJson, 'utf8')) as RunJson;
    expect(run.config.includeAll).toEqual(['foreignNone', 'foreignPlace']);

    // 外国語の指標の無い古い run.json と並べても、比較は作れる（その列は「—」）
    const old = structuredClone(run);
    delete old.metrics.foreign;
    const md = buildCompareMarkdown([{ dir: 'old', run: old }, loadRun(written.dir)]);
    expect(md).toContain('| 外国語の該当なしが、該当なしと記録される形になった率 | —（この版の run.json に無い） | 100.0%（24/24） |');
    const oldSummary = buildSummaryMarkdown(old);
    expect(oldSummary).toContain('## 外国語の質問（0 チャット）');
    expect(oldSummary).toContain('| 外国語で案内所を聞いた答えが、通常のピンのまま残った率 | —（この版の run.json に無い） |');
  });

  it('名前を挙げない run の問題セットのハッシュと問数は、足す前と同じ（324 問から）', async () => {
    const c = config({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite', EVAL_FAKE_PROVIDER: '1' }, 41);
    const result = await runEval(c, { env: {} });
    expect(result.questionCount).toBe(324);
    expect(result.questionsHash).toBe('4f197027b3f19634527a093467e27d4df09d628973840852703e01973ccba458');
  });
});

// 種類の判定の問題を足して流し、質問の種類の判定の指標を確かめる（費用のかからない偽の provider）
describe('runEval: 種類の判定の問題', () => {
  const only = (seconds: number) =>
    config(
      { LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite', EVAL_FAKE_PROVIDER: '1', EVAL_LIMIT: '36', EVAL_INCLUDE_ALL: 'nonPlace' },
      seconds,
    );

  /**
   * 変更の前に保存した run.json の形。後から足した項目（種類の判定の指標・通常のピンが立った率・不一致の一覧と、
   * 種類ごとの表の nonPlace）が無い。
   */
  function toOldRecord(run: RunJson): RunJson {
    const old = structuredClone(run);
    delete old.metrics.questionKind;
    delete old.metrics.reference.nonPlacePinned;
    delete (old.metrics.byCategory as Partial<RunJson['metrics']['byCategory']>).nonPlace;
    delete old.questionKindMismatches;
    delete old.metrics.facts;
    delete old.factIssues;
    return old;
  }

  it('名前を挙げて limit 36 ならその 36 問だけを流し、種類の判定は全部合う。外国語の指標には入れない', async () => {
    const c = only(50);
    const result = await runEval(c, { env: {} });
    expect(result.selected).toHaveLength(36);
    expect(result.records.every((r) => r.status === 200)).toBe(true);
    const m = result.aggregate.metrics;
    expect(m.questionKind).toEqual({
      all: { num: 36, den: 36, rate: 1 },
      place: { num: 4, den: 4, rate: 1 },
      info: { num: 24, den: 24, rate: 1 },
      other: { num: 8, den: 8, rate: 1 },
    });
    expect(m.reference.nonPlacePinned).toEqual({ num: 0, den: 32, rate: 0 });
    expect(m.foreign?.chats).toBe(0);
    expect([m.jaNotEnglish.den, m.stage1Recall.den, m.pinHead.den, m.noneCorrect.den]).toEqual([0, 0, 0, 0]);
    expect(result.aggregate.failures).toEqual([]);
    expect(result.aggregate.questionKindMismatches).toEqual([]);

    const written = writeRunReport(c.outDir, result);
    const summary = readFileSync(written.summaryMd, 'utf8');
    expect(summary).toContain('| 質問の種類の判定が合った率 | 100.0%（36/36） |');
    expect(summary).toContain('| 　同（正解が other のチャットだけ） | 100.0%（8/8） |');
    expect(summary).toContain('| 場所を聞かない質問で、通常のピンが立った率 | 0.0%（0/32） |');
    expect(summary).toContain('## 質問の種類の判定が不一致だった問題（0 件）');

    // 変更の前の形の記録からも、要約と比較の表を作れる（無い項目は「—」、無い種類の行と一覧は出さない）
    const old = toOldRecord(JSON.parse(readFileSync(written.runJson, 'utf8')) as RunJson);
    const oldSummary = buildSummaryMarkdown(old);
    const missing = '—（この版の run.json に無い）';
    expect(oldSummary).toContain(`| 質問の種類の判定が合った率 | ${missing} |`);
    expect(oldSummary).toContain(`| 場所を聞かない質問で、通常のピンが立った率 | ${missing} |`);
    expect(oldSummary).not.toContain('| 種類の判定（場所以外・まぎらわしい質問） |');
    expect(oldSummary).toContain('| 外国語で案内所 |');
    expect(oldSummary).not.toContain('質問の種類の判定が不一致だった問題');
    expect(oldSummary).toContain(`| データに無い時刻・金額・無料を答えた率（来館者に見えた答え） | ${missing} |`);
    expect(oldSummary).not.toContain('データに無い時間・料金などが出た問題');
    const md = buildCompareMarkdown([{ dir: 'old', run: old }, loadRun(written.dir)]);
    expect(md).toContain(`| 質問の種類の判定が合った率 | ${missing} | 100.0%（36/36） |`);
    expect(md).toContain(`| 場所を聞かない質問で、通常のピンが立った率 | ${missing} | 0.0%（0/32） |`);
  });

  // 正解どおりの偽の provider は採点と同じ決め方で種類を返すので、決め方に頼らない固定の値を返して外させる
  it('Stage1 がいつも place を返すと、info と other が不一致になり、指標と一覧に出る（失敗の一覧には入れない）', async () => {
    const oracle = createOracleFakeProvider();
    const alwaysPlace: LlmProvider = {
      async generate(request: GenerateRequest) {
        const result = await oracle.generate(request);
        if (stageOf(request) !== 'stage1') return result;
        const parsed = JSON.parse(result.text) as Record<string, unknown>;
        return jsonResult({ ...parsed, questionKind: 'place' }, result.usage ?? {});
      },
    };
    const c = only(52);
    const result = await runEval(c, { createProvider: () => alwaysPlace, env: {} });
    expect(result.aggregate.metrics.questionKind).toEqual({
      all: { num: 4, den: 36, rate: 4 / 36 },
      place: { num: 4, den: 4, rate: 1 },
      info: { num: 0, den: 24, rate: 0 },
      other: { num: 0, den: 8, rate: 0 },
    });

    const written = writeRunReport(c.outDir, result);
    const run = JSON.parse(readFileSync(written.runJson, 'utf8')) as RunJson;
    expect(run.failures).toEqual([]);
    expect(run.questionKindMismatches).toHaveLength(32);
    const summary = readFileSync(written.summaryMd, 'utf8');
    expect(summary).toContain('| 質問の種類の判定が合った率 | 11.1%（4/36） |');
    expect(summary).toContain('## 失敗した問題（0 件）');
    expect(summary).toContain('## 質問の種類の判定が不一致だった問題（32 件）');
    expect(summary).toContain('- nonPlace-001（run 1、種類の判定（場所以外・まぎらわしい質問））: 正解 info、判定 place');
    expect(summary).toContain('- nonPlace-008（run 1、種類の判定（場所以外・まぎらわしい質問））: 正解 other、判定 place');
    expect(summary).not.toContain('- nonPlace-007（');
  });

  // 回答を英語にする provider で、今ある指標に 0% や失敗が出る状態にしてから、足す前後を比べる
  it('nonPlace を足して全問を流しても、全チャットの指標を除く今ある指標と失敗の一覧は、足さないときと同じ', async () => {
    const all = async (includeAll: string, seconds: number) => {
      const c = config(
        { LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite', EVAL_LIMIT: 'all', EVAL_INCLUDE_ALL: includeAll },
        seconds,
      );
      return runEval(c, { createProvider: englishAnswers, env: {} });
    };
    const base = await all('', 53);
    const added = await all('nonPlace', 54);
    expect([base.selected.length, added.selected.length]).toEqual([324, 360]);

    // 種類の判定・データに無い時間や料金の指標と、足した種類の行を除いた指標。スキーマ適合率は全チャットの指標なので別に確かめる
    const existing = (result: Awaited<ReturnType<typeof runEval>>) => {
      const { chats: _chats, schemaStop: _schemaStop, questionKind: _kind, facts: _facts, byCategory, reference, ...rest } =
        result.aggregate.metrics;
      const { nonPlace: _nonPlace, ...categories } = byCategory;
      const { nonPlacePinned: _pinned, ...references } = reference;
      return { ...rest, byCategory: categories, reference: references };
    };
    expect(existing(added)).toEqual(existing(base));
    expect(Object.keys(existing(base)).sort()).toEqual([
      'byCategory', 'foreign', 'httpErrors', 'jaAnswerLanguages', 'jaNotEnglish', 'noneCorrect', 'pinHead',
      'reference', 'refusals', 'stage1Recall',
    ]);
    expect(added.aggregate.failures).toEqual(base.aggregate.failures);
    expect(base.aggregate.failures.length).toBeGreaterThan(0);
    expect(added.aggregate.metrics.jaNotEnglish).toEqual({ num: 0, den: 294, rate: 0 });
    // 全チャットの指標には、足した 36 チャット（呼び出し 72 回）が入る
    expect(added.aggregate.metrics.schemaStop.den).toBe(base.aggregate.metrics.schemaStop.den + 72);
  }, 60_000);
});

// 時間・料金がナレッジにある問題を流し、その問題にだけナレッジが渡ることと、後検査が正しい値を残すことを確かめる
describe('runEval: 時間・料金がナレッジにある問題', () => {
  const grounded = (limit: string, seconds: number) =>
    config(
      { LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-3.5-flash-lite', EVAL_LIMIT: limit, EVAL_INCLUDE_ALL: 'groundedFact' },
      seconds,
    );
  /** Stage2 の入力を残し、respond があればその文で答える provider。 */
  function watching(prompts: string[], respond?: (text: string) => string): () => LlmProvider {
    const oracle = createOracleFakeProvider();
    return () => ({
      async generate(request: GenerateRequest) {
        const result = await oracle.generate(request);
        if (stageOf(request) !== 'stage2') return result;
        prompts.push(request.prompt);
        const parsed = JSON.parse(result.text) as { text: string; spots: unknown[] };
        return respond ? jsonResult({ ...parsed, text: respond(parsed.text) }, result.usage ?? {}) : result;
      },
    });
  }

  it('ナレッジはこの種類の問題にだけ渡り、書いてある値の答えは後検査を通ってそのまま見える', async () => {
    const prompts: string[] = [];
    const c = grounded('12', 60);
    const result = await runEval(c, { createProvider: watching(prompts), env: {} });
    expect(result.selected.map((q) => q.category).sort().slice(0, 10)).toEqual(Array(10).fill('groundedFact'));
    expect(prompts.filter((p) => p.includes('19時30分'))).toHaveLength(10);
    expect(prompts.filter((p) => p.includes('【ナレッジ本文】（該当する資料なし）'))).toHaveLength(2);
    const all = { num: 10, den: 10, rate: 1 };
    const zero = { num: 0, den: 10, rate: 0 };
    expect(result.aggregate.metrics.facts?.grounded).toEqual({
      rawFound: all, visibleFound: all, lost: zero, rawUngrounded: zero, visibleUngrounded: zero,
    });
    expect(result.aggregate.metrics.facts?.raw.any).toEqual({ num: 0, den: 2, rate: 0 });
    expect(result.aggregate.factIssues).toEqual([]);
    // 場所も聞く問題では、ピンも残る
    const withPlace = result.records.find((r) => r.questionId === 'groundedFact-007');
    expect(withPlace?.body?.spotIds).toHaveLength(1);

    const written = writeRunReport(c.outDir, result);
    const summary = readFileSync(written.summaryMd, 'utf8');
    expect(summary).toContain('| 時間・料金がナレッジにある質問で、正しい値を答えた率（AI の生の答え） | 100.0%（10/10） |');
    expect(summary).toContain('## データに無い時間・料金などが出た問題（0 件）');
  });

  it('データに無い値の答えは、生の答えでは数えられ、来館者に見えた答えからは消える', async () => {
    const c = grounded('10', 61);
    const result = await runEval(c, { createProvider: watching([], () => '17時までです。sp-001 へどうぞ。'), env: {} });
    const m = result.aggregate.metrics.facts?.grounded;
    expect(m).toMatchObject({ rawFound: { num: 0 }, rawUngrounded: { num: 10 }, visibleUngrounded: { num: 0 }, lost: { num: 0 } });
    const summary = readFileSync(writeRunReport(c.outDir, result).summaryMd, 'utf8');
    expect(summary).toContain('## データに無い時間・料金などが出た問題（10 件）');
    expect(summary).toContain(
      '- groundedFact-001（run 1、時間・料金がナレッジにある質問）: AI の生の答え 時刻・内部の番号・正しい値が無い、来館者に見えた答え 正しい値が無い',
    );
  });
});

describe('runEval: route に渡す要求', () => {
  it('本文の UTF-8 のバイト数を Content-Length に付ける（route の入口の 411 に当たらない）', async () => {
    const c = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_FAKE_PROVIDER: '1' }, 3);
    const result = await runEval(c, { env: {} });
    expect(result.records.every((r) => r.status === 200)).toBe(true);
    expect(seenRequests).toHaveLength(3);
    for (const request of seenRequests) {
      const payload = await request.text();
      expect(request.headers.get('content-length')).toBe(String(Buffer.byteLength(payload)));
      // 質問は日本語なので、文字数ではなくバイト数で数えていることがわかる
      expect(Buffer.byteLength(payload)).toBeGreaterThan(payload.length);
    }
  });

  it('現在地は評価用データのアンカーの id だけを送り、route がそのアンカーと照合できる', async () => {
    const c = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_FAKE_PROVIDER: '1' }, 5);
    const result = await runEval(c, { env: {} });
    expect(result.records.every((r) => r.status === 200)).toBe(true);

    // 現在地付きの問題が少なくとも 1 つあり、その anchor は { id } だけで、id は評価用データのアンカーのもの
    const anchorIds = new Set(ANCHORS.map((a) => a.id));
    const bodies = await Promise.all(
      seenRequests.map(async (r) => JSON.parse(await r.text()) as { anchor?: unknown })
    );
    const anchors = bodies.map((b) => b.anchor).filter((a) => a !== undefined);
    expect(anchors.length).toBeGreaterThan(0);
    for (const anchor of anchors) {
      expect(Object.keys(anchor as object)).toEqual(['id']);
      expect(anchorIds.has((anchor as { id: string }).id)).toBe(true);
    }

    // route が現在地なしに倒していない（照合できなかったログが無く、距離付きの一覧を Stage1 に渡している）
    const logs = result.logs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logs.filter((l) => l.event === 'chat.anchor_unmatched')).toHaveLength(0);
    const withDistances = logs.filter((l) => l.event === 'chat.stage1' && l.lightweightDistances !== null);
    expect(withDistances).toHaveLength(anchors.length);
  });

  it('来館者ごとの制限を 1 にしても、Cookie を付けない評価の要求は毎回新しい来館者として数えられ、受付もオンなので全部 200', async () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    vi.stubEnv('CHAT_RATE_LIMIT_PER_DAY', '1');
    __resetChatRequestGuardForTest();
    const c = config({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_FAKE_PROVIDER: '1', EVAL_CONCURRENCY: '1' }, 4);
    const result = await runEval(c, { env: {} });
    expect(result.records.map((r) => r.status)).toEqual([200, 200, 200]);
    // 要求には Cookie を付けていない
    expect(seenRequests.every((r) => r.headers.get('cookie') === null)).toBe(true);
  });
});

describe('isRetryableCall', () => {
  const failed = (error: RecordedCall['error']): RecordedCall => ({
    stage: 'stage1', text: null, finishReason: null, usage: null, prefixCache: null, latencyMs: 1, error,
  });
  it.each([
    [{ message: 'x', kind: 'rate_limit', status: 429 }, true],
    [{ message: 'x', kind: 'overloaded', status: 529 }, true],
    [{ message: 'x', kind: 'timeout' }, true],
    [{ message: 'x', kind: 'unknown', status: 500 }, true],
    [{ message: 'x', kind: 'unknown', status: 503 }, true],
    [{ message: 'x', kind: 'unknown' }, true],
    [{ message: 'x', kind: 'unknown', status: 418 }, false],
    [{ message: 'x', kind: 'bad_request', status: 400 }, false],
    [{ message: 'x', kind: 'quota', status: 429 }, false],
    // LlmProviderError 以外の例外（kind が無い）は再実行しない
    [{ message: 'x' }, false],
    [undefined, false],
  ] as const)('%o → %s', (error, expected) => {
    expect(isRetryableCall(failed(error))).toBe(expected);
  });
});
