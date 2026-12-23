// 評価の実行器。app/src/app/api/chat/route.ts の POST を直接呼ぶ（本番と同じ経路を測るため）。
// データ・ファイルは memory の偽実装、ナレッジ検索は問題が持つ文書だけを返す偽実装、LLM は getLlmProvider() を記録用に包んで差し込む。
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/chat/route';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import type { ChatRequestAnchor } from '@/lib/chat/types';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { __setLlmProviderForTest, getLlmProvider } from '@/lib/llm';
import type { LlmProvider } from '@/lib/llm/types';
import { __setKnowledgeSearchForTest } from '@/lib/search';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';
import type { KnowledgeSearch } from '@/lib/search/types';
import { AREA_ID, generateDataset, type EvalDataset } from './dataset';
import { createOracleFakeProvider, type RunnerMeta } from './fakeProvider';
import {
  aggregate,
  gradeChat,
  type ChatGrade,
  type ChatRecord,
  type ChatResponseBody,
  type PriorAttempt,
  type RunAggregate,
} from './grade';
import { expectationFor, type Expectation } from './groundTruth';
import { resolvePrice, type ResolvedPrice } from './prices';
import { GROUNDED_KNOWLEDGE, eligibleQuestions, generateQuestions, questionsHash, selectQuestions, type EvalQuestion } from './questions';
import { createRateLimiter, type RateLimiter } from './rateLimiter';
import { createRecordingProvider, currentCallContext, withCallContext, type RecordedCall } from './recordingProvider';
import { formatStartLine, type RunConfig } from './runConfig';

/** 評価で入れておく、受付がオンの切り替えの文書（期限と全体の 1 日の上限は事実上なし）。 */
const EVAL_CHAT_CONTROL = { enabledUntil: Number.MAX_SAFE_INTEGER, dailyLimit: Number.MAX_SAFE_INTEGER };

/** 問題が持つナレッジを検索に当てるときの関連度（どのしきい値でも足切りされない値）。 */
const EVAL_KNOWLEDGE_SCORE = 1;

/** 問題のナレッジの本文を置くキー。 */
const knowledgeKey = (docId: string) => `knowledge/${AREA_ID}/${docId}.txt`;

/**
 * 問題が持つナレッジだけを返す検索。文書はデータに全部入れておくが、ナレッジを持たない問題では 1 件も当たらないので、
 * それらの問題の AI への入力は、文書を足す前と変わらない。検索のほかの操作は評価で使わない。
 */
function createQuestionKnowledgeSearch(base: KnowledgeSearch): KnowledgeSearch {
  return {
    ...base,
    async search(query) {
      const docs = currentCallContext<RunnerMeta>()?.meta?.question.knowledge ?? [];
      return docs.slice(0, query.limit).map((d) => ({ docId: d.docId, score: EVAL_KNOWLEDGE_SCORE }));
    },
  };
}

/** 再実行する例外の分類（SDK の再試行の後も残ったもの）。ほかに HTTP 5xx と接続エラーも再実行する（isRetryableCall）。 */
const RETRYABLE_KINDS = new Set(['rate_limit', 'overloaded', 'timeout']);
/** run を中止する例外の分類（設定の誤り・上限）。 */
const ABORT_KINDS = new Set(['bad_request', 'quota']);
const ABORT_STATUSES = new Set([400, 401, 403, 404]);
export const MAX_ATTEMPTS = 3;

export interface RunnerDeps {
  /** LLM（既定: config.fakeProvider なら偽の provider、そうでなければ getLlmProvider()）。 */
  createProvider?: () => LlmProvider;
  progress?: (line: string) => void;
  rateLimiter?: RateLimiter;
  /** 再実行の前の待ち（テスト用に差し替える）。 */
  sleep?: (ms: number) => Promise<void>;
  env?: Record<string, string | undefined>;
}

export interface RunResult {
  config: RunConfig;
  dataset: EvalDataset;
  questionsHash: string;
  questionCount: number;
  selected: EvalQuestion[];
  expectations: Map<string, Expectation>;
  records: ChatRecord[];
  grades: ChatGrade[];
  aggregate: RunAggregate;
  price: ResolvedPrice;
  /** route のログ（stdout の JSON 1 行ずつ。問題 ID と回を足したもの）。 */
  logs: string[];
  finishedAt: string;
  /** 中止したときの理由。 */
  aborted: string | null;
}

function describeRetryCause(calls: readonly RecordedCall[]): string {
  const c = calls.find(isRetryableCall);
  if (!c?.error) return '失敗';
  return `${c.stage} の ${c.error.kind ?? 'error'}${c.error.status !== undefined ? `（HTTP ${c.error.status}）` : ''}`;
}

function abortReasonOf(calls: readonly RecordedCall[]): string | null {
  for (const c of calls) {
    if (!c.error) continue;
    if ((c.error.kind && ABORT_KINDS.has(c.error.kind)) || (c.error.status && ABORT_STATUSES.has(c.error.status))) {
      return `${c.stage} の呼び出しが ${c.error.kind ?? 'error'}${c.error.status ? `（HTTP ${c.error.status}）` : ''} で失敗: ${c.error.message}`;
    }
  }
  return null;
}

/**
 * 問題単位で再実行してよい失敗か。
 *  - kind が rate_limit / overloaded / timeout
 *  - HTTP 500 以上（OpenAI の 500・503、Anthropic の 500 api_error など。アダプタでは kind が unknown になる）
 *  - 接続エラー（LlmProviderError の kind が unknown で status が無い。APIConnectionError など）
 * bad_request・quota と 400 / 401 / 403 / 404 は abortReasonOf が先に run を中止する。
 */
export function isRetryableCall(call: RecordedCall): boolean {
  const error = call.error;
  if (!error || error.kind === undefined) return false;
  if (RETRYABLE_KINDS.has(error.kind)) return true;
  if (error.status !== undefined && error.status >= 500) return true;
  return error.kind === 'unknown' && error.status === undefined;
}

function isRetryable(calls: readonly RecordedCall[]): boolean {
  return calls.some(isRetryableCall);
}

/** AI に渡しうるデータの文（ナレッジは問題ごとに違うので、採点のときに問題から足す）。 */
export function factSourceTexts(dataset: EvalDataset): string[] {
  return [
    ...dataset.spots.flatMap((s) => [s.name, ...s.labels, s.description]),
    ...dataset.anchors.map((a) => a.label),
    dataset.area.name,
    dataset.area.fallbackMessage ?? '',
  ];
}

export async function runEval(config: RunConfig, deps: RunnerDeps = {}): Promise<RunResult> {
  const env = deps.env ?? process.env;
  const progress = deps.progress ?? (() => undefined);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const dataset = generateDataset(config.seed, { spotCount: config.spotCount });
  // 問題セットのハッシュと問数は、抜き出しの対象の問題で数える（名前を挙げたときだけ選ぶ種類は、挙げたときだけ入る）
  const allQuestions = generateQuestions(dataset, config.seed);
  const questions = eligibleQuestions(allQuestions, config.includeAll);
  const selected = selectQuestions(allQuestions, config.limit, config.seed, config.includeAll);
  const expectations = new Map(selected.map((q) => [q.id, expectationFor(q, dataset)]));
  const questionById = new Map(selected.map((q) => [q.id, q]));
  const price = resolvePrice(config.model, env);
  progress(formatStartLine(config));

  // ---- 差し替え ----
  const logs: string[] = [];
  const originalWrite = process.stdout.write;
  const restore = () => {
    process.stdout.write = originalWrite;
    __setRepositoriesForTest(null);
    __setBlobStoreForTest(null);
    __setKnowledgeSearchForTest(null);
    __setLlmProviderForTest(null);
  };
  try {
    // route のログ（stdout の JSON）を受け取る（llm.provider_selected も含める）
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const meta = currentCallContext<RunnerMeta & { run: number }>()?.meta;
      for (const line of String(chunk).split('\n')) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line) as Record<string, unknown>;
          logs.push(JSON.stringify({ questionId: meta?.question.id ?? null, run: meta?.run ?? null, ...entry }));
        } catch {
          logs.push(JSON.stringify({ questionId: meta?.question.id ?? null, raw: line }));
        }
      }
      return true;
    }) as typeof process.stdout.write;

    // 本物の provider は、env（LLM_PROVIDER / LLM_MODEL / LLM_EFFORT など）を入れた後に、
    // 差し替えと生成済みの実装を捨ててから作る（同じプロセスで別の設定の run を流しても前の実装を使わない）。
    let inner: LlmProvider;
    if (deps.createProvider) inner = deps.createProvider();
    else if (config.fakeProvider) inner = createOracleFakeProvider();
    else {
      __setLlmProviderForTest(null);
      inner = getLlmProvider();
    }
    const blobs = createMemoryBlobStore(
      Object.fromEntries(
        GROUNDED_KNOWLEDGE.map((d) => [
          knowledgeKey(d.docId),
          { body: `${d.title}\n\n${d.body}\n`, contentType: 'text/plain; charset=utf-8' },
        ]),
      ),
    );
    // チャットの受付は既定でオフ（管理画面でオンにするまで 503）なので、評価ではオンの状態を入れておく。
    // 期限はずっと先、全体の 1 日の上限は問題数より十分大きくして、評価の途中で受付に断られないようにする
    // （受付の切り替えと上限は評価で測るものではない）。評価の要求は Cookie を付けないので、毎回新しい来館者として
    // 数えられ、来館者ごとの上限にも当たらない。
    __setRepositoriesForTest(
      createMemoryRepositories({
        areas: [dataset.area],
        spots: dataset.spots,
        anchorPoints: dataset.anchors,
        knowledgeDocs: GROUNDED_KNOWLEDGE.map((d) => ({
          id: d.docId,
          title: d.title,
          gcsPath: knowledgeKey(d.docId),
          areaId: AREA_ID,
          syncStatus: 'synced',
          createdAt: 1,
        })),
        chatControl: EVAL_CHAT_CONTROL,
      }),
    );
    __setBlobStoreForTest(blobs);
    __setKnowledgeSearchForTest(createQuestionKnowledgeSearch(createMemoryKnowledgeSearch([], { getBlobStore: () => blobs })));
    __setLlmProviderForTest(createRecordingProvider(inner));
  } catch (error) {
    restore();
    throw error;
  }

  const limiter =
    deps.rateLimiter ?? createRateLimiter({ perMinute: config.chatsPerMinute, concurrency: config.concurrency });
  const records: Array<ChatRecord & { order: number }> = [];
  let aborted: string | null = null;
  const total = selected.length * config.runs;
  let done = 0;

  async function runChatOnce(question: EvalQuestion, run: number) {
    const anchor = question.anchorId ? dataset.anchors.find((a) => a.id === question.anchorId) : undefined;
    // 来館者の画面と同じく、現在地はアンカーの id だけを送る（route は id でエリアのアンカーと照合する）
    const body = {
      message: question.text,
      areaId: dataset.area.id,
      ...(anchor ? { anchor: { id: anchor.id } satisfies ChatRequestAnchor } : {}),
    };
    const payload = JSON.stringify(body);
    const calls: RecordedCall[] = [];
    const meta: RunnerMeta & { run: number } = {
      question,
      expectation: expectations.get(question.id) as Expectation,
      fallbackSpotId: dataset.area.fallbackSpotId,
      fallbackMessage: dataset.area.fallbackMessage,
      run,
    };
    const started = performance.now();
    let status = 0;
    let responseBody: ChatResponseBody | null = null;
    try {
      const response = await withCallContext({ calls, meta }, () =>
        POST(
          new NextRequest('http://localhost/api/chat', {
            method: 'POST',
            body: payload,
            // route の入口は本文の大きさを Content-Length で確かめ、無い要求を 411 で断るので、ブラウザーと同じく本文のバイト数を付ける
            headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
          }),
        ),
      );
      status = response.status;
      responseBody = (await response.json()) as ChatResponseBody;
    } catch (error) {
      responseBody = { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    return { status, body: responseBody, calls, latencyMs: performance.now() - started };
  }

  // 試行ごとに limiter の枠を取り直す（再実行も毎分の開始数と並列数に数える。待ちの間は枠を持たない）。
  // 問題の順に limiter.run を呼ぶので、最初の試行の開始順は問題の順のまま。再実行は列の後ろに並ぶ。
  async function runChat(question: EvalQuestion, run: number, order: number): Promise<void> {
    const prior: PriorAttempt[] = [];
    let attempt = 0;
    for (;;) {
      attempt++;
      const result = await limiter.run(async () => (aborted ? null : runChatOnce(question, run)));
      if (!result) {
        // 再実行の枠を待つ間に run が中止された。前の試行があれば、その最後を記録に残す（課金された呼び出しを落とさない）
        const last = prior.pop();
        if (last) {
          records.push({ questionId: question.id, run, attempts: attempt - 1, priorAttempts: prior, ...last, body: null, order });
          done++;
        }
        return;
      }
      const abortReason = result.status === 200 ? null : abortReasonOf(result.calls);
      if (result.status !== 200 && !abortReason && attempt < MAX_ATTEMPTS && isRetryable(result.calls)) {
        prior.push({ status: result.status, latencyMs: result.latencyMs, calls: result.calls });
        progress(
          `[eval] 再実行 run${run} ${question.id} HTTP ${result.status}（試行 ${attempt} が ${describeRetryCause(result.calls)}）`,
        );
        await sleep(2_000 * attempt);
        continue;
      }
      // 採点は最後の試行で行う。前の試行の呼び出しは priorAttempts に残し、費用と usage に合算する
      records.push({ questionId: question.id, run, attempts: attempt, priorAttempts: prior, ...result, order });
      done++;
      progress(
        `[eval] ${done}/${total} run${run} ${question.id} HTTP ${result.status} ${Math.round(result.latencyMs)}ms` +
          (attempt > 1 ? ` (試行 ${attempt})` : ''),
      );
      if (abortReason && !aborted) aborted = abortReason;
      return;
    }
  }

  try {
    const tasks: Array<Promise<void>> = [];
    let order = 0;
    for (let run = 1; run <= config.runs; run++) {
      for (const question of selected) {
        tasks.push(runChat(question, run, order++));
      }
    }
    await Promise.all(tasks);
  } finally {
    restore();
  }

  records.sort((a, b) => a.order - b.order);
  const plainRecords: ChatRecord[] = records.map(({ order: _order, ...r }) => r);
  const context = {
    validSpotIds: new Set(dataset.spots.map((s) => s.id)),
    fallbackSpotId: dataset.area.fallbackSpotId,
    properNames: dataset.properNames,
    fallbackMessage: dataset.area.fallbackMessage,
    spotNames: new Map(dataset.spots.map((s) => [s.id, s.name])),
    factSourceTexts: factSourceTexts(dataset),
  };
  const grades = plainRecords.map((r) =>
    gradeChat(r, questionById.get(r.questionId) as EvalQuestion, expectations.get(r.questionId) as Expectation, context),
  );

  return {
    config,
    dataset,
    questionsHash: questionsHash(questions),
    questionCount: questions.length,
    selected,
    expectations,
    records: plainRecords,
    grades,
    aggregate: aggregate(plainRecords, grades, questionById, price),
    price,
    logs,
    finishedAt: new Date().toISOString(),
    aborted,
  };
}
