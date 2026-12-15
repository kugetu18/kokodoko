// 評価用の単価表（USD / 100 万トークン）と、1 回の生成の費用の見積り。
// 表にあるモデルは常に表の単価を使う（LLM_PRICE_* では上書きしない。本番用の単価が export されたシェルで
// 別のモデルを流しても、黙って別の単価にならないように）。表に無いモデルだけ、入力と出力の単価が env にあれば
// それを使い、無ければ「不明」。
import type { TokenUsage } from '@/lib/llm/types';

export interface ModelPrice {
  inputPerMUsd: number;
  outputPerMUsd: number;
  /** キャッシュ読み。未設定なら入力の単価で数える。 */
  cachedInputPerMUsd?: number;
  /** キャッシュ書き。未設定なら入力の単価で数える。 */
  cacheWritePerMUsd?: number;
}

export interface PriceEntry {
  /** 表示名。 */
  name: string;
  /** モデル ID（完全一致、または `<ID>-` / `<ID>@` で始まる版付きの ID に当たる）。 */
  ids: readonly string[];
  price: ModelPrice;
}

export const PRICE_TABLE: readonly PriceEntry[] = [
  {
    name: 'Claude Haiku 5.5',
    ids: ['claude-haiku-5-5'],
    price: { inputPerMUsd: 0.1, cachedInputPerMUsd: 0.01, cacheWritePerMUsd: 0.125, outputPerMUsd: 0.5 },
  },
  {
    name: 'Claude Sonnet 5.5',
    ids: ['claude-sonnet-5-5'],
    price: { inputPerMUsd: 2, cachedInputPerMUsd: 0.2, cacheWritePerMUsd: 2.5, outputPerMUsd: 10 },
  },
  {
    name: 'gpt-6-luna',
    ids: ['gpt-6-luna'],
    price: { inputPerMUsd: 0.1, cachedInputPerMUsd: 0.01, cacheWritePerMUsd: 0.125, outputPerMUsd: 0.5 },
  },
  {
    name: 'Gemini 3.5 Flash-Lite',
    ids: ['gemini-3.5-flash-lite'],
    price: { inputPerMUsd: 0.3, cachedInputPerMUsd: 0.03, outputPerMUsd: 2.5 },
  },
];

export const PRICE_ENV = {
  input: 'LLM_PRICE_INPUT_PER_M_USD',
  output: 'LLM_PRICE_OUTPUT_PER_M_USD',
  cachedInput: 'LLM_PRICE_CACHED_INPUT_PER_M_USD',
  cacheWrite: 'LLM_PRICE_CACHE_WRITE_PER_M_USD',
  usdJpy: 'COST_ESTIMATE_USD_JPY',
} as const;

export const DEFAULT_USD_JPY = 150;

/** table: 単価表、env: 表に無いモデルで LLM_PRICE_* を使った、unknown: 不明。 */
export type PriceSource = 'table' | 'env' | 'unknown';

export interface ResolvedPrice {
  /** null なら費用は「不明」。 */
  price: ModelPrice | null;
  source: PriceSource;
  /** 表で当たった行の表示名。 */
  tableName: string | null;
  usdJpy: number;
}

type Env = Record<string, string | undefined>;

function readPrice(env: Env, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} は 0 以上の数値で指定してください（現在値: "${raw}"）。`);
  }
  return value;
}

export function findTablePrice(model: string): PriceEntry | null {
  const id = model.trim().toLowerCase();
  return (
    PRICE_TABLE.find((e) =>
      e.ids.some((known) => id === known || id.startsWith(`${known}-`) || id.startsWith(`${known}@`)),
    ) ?? null
  );
}

/** モデルの単価を決める（表にあれば表の単価だけ。表に無ければ LLM_PRICE_*。どちらも無ければ不明）。 */
export function resolvePrice(model: string, env: Env): ResolvedPrice {
  const usdJpy = readPrice(env, PRICE_ENV.usdJpy) ?? DEFAULT_USD_JPY;
  const entry = findTablePrice(model);
  if (entry) {
    return { price: { ...entry.price }, source: 'table', tableName: entry.name, usdJpy };
  }
  const inputPerMUsd = readPrice(env, PRICE_ENV.input);
  const outputPerMUsd = readPrice(env, PRICE_ENV.output);
  if (inputPerMUsd !== undefined && outputPerMUsd !== undefined) {
    const cachedInputPerMUsd = readPrice(env, PRICE_ENV.cachedInput);
    const cacheWritePerMUsd = readPrice(env, PRICE_ENV.cacheWrite);
    return {
      price: {
        inputPerMUsd,
        outputPerMUsd,
        ...(cachedInputPerMUsd !== undefined ? { cachedInputPerMUsd } : {}),
        ...(cacheWritePerMUsd !== undefined ? { cacheWritePerMUsd } : {}),
      },
      source: 'env',
      tableName: null,
      usdJpy,
    };
  }
  return { price: null, source: 'unknown', tableName: null, usdJpy };
}

/** measured: 実測、uncached: キャッシュ無し換算。 */
export type CostMode = 'measured' | 'uncached';

/**
 * 1 回の生成の費用（USD）。
 *  - measured（実測）: 非キャッシュ入力 × 入力 ＋ キャッシュ読み × 読み ＋ 書き × 書き ＋ (出力 ＋ 推論) × 出力
 *  - uncached（キャッシュ無し換算）: 入力の全量を入力の単価で数える（キャッシュ読みの割引も、書き込みの割増も含まない。
 *    明示的なブレークポイントを置く Anthropic・OpenAI で本番の命中が 0% なら前置は毎回書き込みになるので、
 *    その最悪値はこれより高い）
 * 推論が出力に含まれる実装（reasoningIncludedInOutput）では reasoningTokens は 0 なので、どちらの形でも二重に数えない。
 */
export function estimateCallCostUsd(
  usage: TokenUsage,
  price: ModelPrice,
  mode: CostMode,
): number {
  const input = usage.inputTokens + usage.toolInputTokens;
  const output = usage.outputTokens + usage.reasoningTokens;
  if (mode === 'uncached') {
    return (input * price.inputPerMUsd + output * price.outputPerMUsd) / 1_000_000;
  }
  const cached = usage.cachedInputTokens;
  const written = usage.cacheWriteInputTokens ?? 0;
  const uncached = Math.max(0, input - cached - written);
  return (
    (uncached * price.inputPerMUsd +
      cached * (price.cachedInputPerMUsd ?? price.inputPerMUsd) +
      written * (price.cacheWritePerMUsd ?? price.inputPerMUsd) +
      output * price.outputPerMUsd) /
    1_000_000
  );
}
