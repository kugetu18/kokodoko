// env（cli.mjs が写した値）から run の設定を作り、run ID を決める。
import { join } from 'node:path';
import { parseLlmEffort } from '@/lib/llm/effort';
import type { LlmEffort } from '@/lib/llm/types';
import { DEFAULT_LIMIT, DEFAULT_RUNS, PROVIDERS, parseLimit, parsePositiveInt, type EvalProvider } from './cliArgs';
import { DEFAULT_SPOT_COUNT } from './dataset';
import { parseCategoryList, type QuestionCategory } from './questions';

export const DEFAULT_SEED = 20261001;

/** 毎分のチャット数と並列数の既定（社ごと。上限は控えめに置く）。 */
export const RATE_DEFAULTS: Record<EvalProvider, { chatsPerMinute: number; concurrency: number }> = {
  anthropic: { chatsPerMinute: 12, concurrency: 2 },
  openai: { chatsPerMinute: 15, concurrency: 2 },
  gemini: { chatsPerMinute: 15, concurrency: 2 },
};

export interface RunConfig {
  runId: string;
  startedAt: string;
  provider: EvalProvider;
  model: string;
  /** LLM_EFFORT が未設定なら 'none'（env の既定と同じ。3 社とも）。 */
  effort: LlmEffort;
  seed: number;
  limit: number | 'all';
  /** 先に全問を入れる問題の種類（--include-all。指定なしは []）。 */
  includeAll: QuestionCategory[];
  runs: number;
  label: string | null;
  spotCount: number;
  chatsPerMinute: number;
  concurrency: number;
  /** 出力先の親ディレクトリ（run は <outBase>/<runId>/）。 */
  outBase: string;
  outDir: string;
  /** EVAL_FAKE_PROVIDER=1（実行器の確認用の偽の provider）。 */
  fakeProvider: boolean;
  /** 接続先（*_BASE_URL のホスト名、または 'SDK の既定'。キーやパスは含めない）。 */
  endpoint: string;
}

/** 社ごとに、アプリ（env.ts）が SDK に明示的に渡す接続先の変数。gemini は無い。 */
export const BASE_URL_ENV: Record<EvalProvider, string | null> = {
  anthropic: 'ANTHROPIC_BASE_URL',
  openai: 'OPENAI_BASE_URL',
  gemini: null,
};

export const DEFAULT_ENDPOINT = 'SDK の既定';
export const FAKE_ENDPOINT = '偽の provider（通信しない）';

type Env = Record<string, string | undefined>;

/** UTC の日時（例 20261014T053012Z）。 */
export function formatRunTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

function sanitize(part: string): string {
  return part.replace(/[^A-Za-z0-9._-]+/g, '-');
}

/** `<UTC 日時>_<provider>_<model>_ef-<effort>_s<seed>` */
export function buildRunId(args: {
  date: Date;
  provider: string;
  model: string;
  effort: string;
  seed: number;
}): string {
  return [
    formatRunTimestamp(args.date),
    sanitize(args.provider),
    sanitize(args.model),
    `ef-${sanitize(args.effort)}`,
    `s${args.seed}`,
  ].join('_');
}

function trimmed(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

/**
 * 接続先の表示。*_BASE_URL が設定されていればそのホスト名（ポートを含む。利用者名・パス・クエリは出さない）と変数名、
 * 無ければ 'SDK の既定'。ANTHROPIC_BASE_URL は SDK や Claude Code と同じ名前なので、別のツールのために
 * 設定されたシェルで流すと API キーがその接続先に送られる。それに気づけるよう run の開始時に出す。
 */
export function describeEndpoint(provider: EvalProvider, env: Env, fakeProvider = false): string {
  if (fakeProvider) return FAKE_ENDPOINT;
  const name = BASE_URL_ENV[provider];
  const raw = name ? trimmed(env, name) : undefined;
  if (!name || raw === undefined) return DEFAULT_ENDPOINT;
  try {
    return `${new URL(raw).host}（${name}）`;
  } catch {
    return `URL として解釈できない値（${name}）`;
  }
}

/** run の開始時に stderr へ出す 1 行（provider / model / effort と接続先）。 */
export function formatStartLine(config: RunConfig): string {
  return `[eval] 開始: ${config.provider} / ${config.model} / effort ${config.effort}、接続先 ${config.endpoint}`;
}

export function readRunConfig(env: Env, now: Date, appDir: string): RunConfig {
  const rawProvider = trimmed(env, 'LLM_PROVIDER') ?? 'gemini';
  if (!(PROVIDERS as readonly string[]).includes(rawProvider)) {
    throw new Error(`LLM_PROVIDER の値が不正です（"${rawProvider}"）`);
  }
  const provider = rawProvider as EvalProvider;

  const model = trimmed(env, 'LLM_MODEL');
  if (!model) throw new Error('LLM_MODEL が未設定です（--model で指定してください）');

  // アダプタと同じ解釈（parseLlmEffort: 未設定・空白は 'none'、不正値は throw）
  const effort = parseLlmEffort(env.LLM_EFFORT);

  const intOr = (name: string, fallback: number) => {
    const raw = trimmed(env, name);
    return raw === undefined ? fallback : parsePositiveInt(name, raw);
  };
  const seed = intOr('EVAL_SEED', DEFAULT_SEED);
  const rawLimit = trimmed(env, 'EVAL_LIMIT');
  const limit = rawLimit === undefined ? DEFAULT_LIMIT : parseLimit(rawLimit);
  const includeAll = parseCategoryList(env.EVAL_INCLUDE_ALL);
  const runs = intOr('EVAL_RUNS', DEFAULT_RUNS);
  const spotCount = intOr('EVAL_SPOT_COUNT', DEFAULT_SPOT_COUNT);
  const chatsPerMinute = intOr('EVAL_CHATS_PER_MINUTE', RATE_DEFAULTS[provider].chatsPerMinute);
  const concurrency = intOr('EVAL_CONCURRENCY', RATE_DEFAULTS[provider].concurrency);

  const runId = buildRunId({ date: now, provider, model, effort, seed });
  const fakeProvider = trimmed(env, 'EVAL_FAKE_PROVIDER') === '1';
  const outBase = trimmed(env, 'EVAL_OUT_DIR') ?? join(appDir, 'eval-results');
  return {
    runId,
    startedAt: now.toISOString(),
    provider,
    model,
    effort,
    seed,
    limit,
    includeAll,
    runs,
    label: trimmed(env, 'EVAL_LABEL') ?? null,
    spotCount,
    chatsPerMinute,
    concurrency,
    outBase,
    outDir: join(outBase, runId),
    fakeProvider,
    endpoint: describeEndpoint(provider, env, fakeProvider),
  };
}
