/**
 * LLM 境界（LlmProvider）の入口。
 *
 * 呼び出し側は関数の中で `getLlmProvider()` を呼ぶ（モジュールのトップレベルでは呼ばない）。
 * 本番実装は初回呼び出し時に遅延生成してキャッシュする。env もこの関数の中でだけ読む
 * （CI の build は環境変数・認証情報なしで通る必要がある）。
 *
 * 実装は env.llmProvider（LLM_PROVIDER。未設定は gemini）で選ぶ: gemini / openai / anthropic。
 * 未知の値は最初の呼び出しで throw する。生成したときに 1 回だけ info ログ `llm.provider_selected` を出す
 * （接続先のホスト `endpointHost` も出す。キー・プロジェクト ID は出さない）。
 * モデルは 3 社とも LLM_MODEL（必須）、推論の強さは LLM_EFFORT（未設定は none）で選ぶ。
 *
 * テストは `__setLlmProviderForTest(createFakeLlmProvider(...))` で差し替え、
 * afterEach で `__setLlmProviderForTest(null)` に戻す。
 */
import { env, isInvalidEnvNumber, type OptionalEnvNumber } from '@/lib/env';
import { describeGeminiEndpointHost } from '@/lib/gcp/vertexEndpoint';
import { logger } from '@/lib/logger';
import { createDefaultAnthropicLlmProvider } from './anthropicLlmProvider';
import { createDefaultGeminiLlmProvider } from './geminiLlmProvider';
import { createDefaultOpenAiLlmProvider } from './openAiLlmProvider';
import type { LlmEffort, LlmProvider } from './types';

export type * from './types';

let override: LlmProvider | null = null;
let cached: LlmProvider | null = null;

interface SelectedLlmProvider {
  provider: LlmProvider;
  /** ログ用。選んだ実装の識別子（gemini / openai / anthropic）。 */
  selector: string;
  model: string;
  effort: LlmEffort;
  /** ログ用。接続先のホスト（openai / anthropic は describeEndpointHost、gemini は describeGeminiEndpointHost）。 */
  endpointHost: string;
}

/** baseUrl が未設定のときの endpointHost（SDK の既定の接続先を使う）。 */
const SDK_DEFAULT_ENDPOINT_HOST = 'sdk-default';

/**
 * ログ用: 接続先のホスト名だけを返す（パス・クエリ・ユーザー情報は含めない）。
 * 未設定は SDK_DEFAULT_ENDPOINT_HOST、URL として解釈できなければ 'invalid-url'。
 */
function describeEndpointHost(baseUrl: string | undefined): string {
  if (baseUrl === undefined) return SDK_DEFAULT_ENDPOINT_HOST;
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return 'invalid-url';
  }
}

function createSelectedLlmProvider(): SelectedLlmProvider {
  const selector = env.llmProvider;
  switch (selector) {
    case 'gemini': {
      const project = env.geminiProjectId;
      const location = env.geminiLocation;
      const model = env.llmModel;
      const effort = env.llmEffort;
      // 表（effort.ts）に無いモデルは effort によらずここで throw する。
      const provider = createDefaultGeminiLlmProvider({ project, location, model, effort });
      return { provider, selector, model, effort, endpointHost: describeGeminiEndpointHost(location) };
    }
    case 'openai': {
      const model = env.llmModel;
      const effort = env.llmEffort;
      const baseUrl = env.openAiBaseUrl;
      const provider = createDefaultOpenAiLlmProvider({
        apiKey: env.openAiApiKey,
        baseUrl,
        model,
        effort,
      });
      return { provider, selector, model, effort, endpointHost: describeEndpointHost(baseUrl) };
    }
    case 'anthropic': {
      const model = env.llmModel;
      const effort = env.llmEffort;
      const baseUrl = env.anthropicBaseUrl;
      const provider = createDefaultAnthropicLlmProvider({
        apiKey: env.anthropicApiKey,
        baseUrl,
        model,
        effort,
      });
      return { provider, selector, model, effort, endpointHost: describeEndpointHost(baseUrl) };
    }
    default:
      throw new Error(
        `LLM_PROVIDER の値が不正です（"${selector}"）。gemini / openai / anthropic のいずれかを指定してください。`,
      );
  }
}

/** ログ用: 未設定は null、不正値はその旨が分かるオブジェクト、有効な値はそのまま。 */
function describeNumber(value: OptionalEnvNumber): number | null | { invalid: true; raw: string; reason: string } {
  if (value === undefined) return null;
  if (isInvalidEnvNumber(value)) return { invalid: true, raw: value.raw, reason: value.reason };
  return value;
}

/**
 * 生成したときに 1 回だけ出す。プロバイダと単価の組み合わせが合っているかをログで確かめられるようにする。
 * getLlmProvider() の同期性を保つため await しない（logger の実体は同期的な stdout 書き込みで、失敗しても reject しない）。
 */
function logProviderSelected(selected: SelectedLlmProvider): void {
  void logger
    .info({
      event: 'llm.provider_selected',
      provider: selected.selector,
      model: selected.model,
      effort: selected.effort,
      endpointHost: selected.endpointHost,
      priceInputPerMUsd: describeNumber(env.llmPriceInputPerMUsd),
      priceOutputPerMUsd: describeNumber(env.llmPriceOutputPerMUsd),
      priceCachedInputPerMUsd: describeNumber(env.llmPriceCachedInputPerMUsd),
      priceCacheWritePerMUsd: describeNumber(env.llmPriceCacheWritePerMUsd),
      usdJpy: describeNumber(env.costEstimateUsdJpy),
    })
    .catch(() => {});
}

export function getLlmProvider(): LlmProvider {
  if (override) return override;
  if (!cached) {
    const selected = createSelectedLlmProvider();
    cached = selected.provider;
    logProviderSelected(selected);
  }
  return cached;
}

/** テスト専用。null を渡すと本番実装に戻す（生成済みの実装も捨て、次の getLlmProvider() で作り直す）。本番（NODE_ENV=production）では throw する。 */
export function __setLlmProviderForTest(provider: LlmProvider | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setLlmProviderForTest must not be called in production');
  }
  override = provider;
  if (provider === null) cached = null;
}
