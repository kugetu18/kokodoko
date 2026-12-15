/**
 * LlmProvider の Anthropic（Messages API, `@anthropic-ai/sdk`）アダプタ。
 *
 * `@anthropic-ai/sdk` を import するのは lib/llm 配下ではこのファイル（とそのテスト）だけ。
 * 本文の組み立てと応答の変換は anthropicMessages.ts（SDK を import しない純関数）に置く。
 *
 * - effort（中立の値）は生成時に toAnthropicThinking で thinking と output_config.effort に写す。
 *   表に無いモデルで none を指定したら、生成時（最初の getLlmProvider()）に throw する。
 * - SDK の例外は分類してログに残してから、中立の文言の LlmProviderError に包み直して throw する
 *   （来館者に SDK の文言を返さない）。
 * - refusal（stop_reason）は warn ログ `llm.anthropic_refusal` に残し、finishReason は 'safety' を返す。
 */
import Anthropic, {
  APIConnectionTimeoutError,
  APIError,
  BadRequestError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { logger } from '@/lib/logger';
import {
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  buildAnthropicMessagesBody,
  toAnthropicGenerateResult,
  type AnthropicMessageLike,
  type AnthropicMessagesBody,
} from './anthropicMessages';
import { toAnthropicThinking } from './effort';
import { LlmProviderError, type LlmProviderErrorKind } from './errors';
import type { GenerateRequest, GenerateResult, LlmEffort, LlmProvider } from './types';

/** 既定の timeout（ミリ秒）。thinking で長くなるので 30 秒。 */
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 30_000;
/** 既定の再試行回数。 */
export const DEFAULT_ANTHROPIC_MAX_RETRIES = 1;

/** SDK（Anthropic）のうち、このアダプタが使う部分。本物の Anthropic も代入できる。 */
export interface AnthropicClientLike {
  messages: {
    create(
      body: AnthropicMessagesBody,
      options?: { timeout?: number; maxRetries?: number },
    ): Promise<AnthropicMessageLike>;
  };
}

export interface AnthropicLlmProviderOptions {
  client: AnthropicClientLike;
  model: string;
  effort: LlmEffort;
  /** request.maxOutputTokens が無いときの max_tokens。既定は 4,096。 */
  defaultMaxTokens?: number;
}

interface ErrorClassification {
  kind: LlmProviderErrorKind;
  event: string;
  severity: 'warn' | 'error';
}

/**
 * SDK の例外の分類。型付きの例外と HTTP ステータス・error type で判定し、文言では判定しない。
 * - 429 rate_limit_error → rate_limit
 * - 529 overloaded_error → overloaded（SDK では InternalServerError。status か type で判定）
 * - 402 billing_error → quota（残高切れ。判定できない形で返ったときは unknown とし、status と type をログに残す）
 * - 400 invalid_request_error → bad_request（effort と thinking の組み合わせなど）
 * - timeout → timeout
 * - それ以外 → unknown
 */
function classify(err: unknown): ErrorClassification {
  if (err instanceof APIConnectionTimeoutError) {
    return { kind: 'timeout', event: 'llm.anthropic_timeout', severity: 'warn' };
  }
  if (err instanceof RateLimitError) {
    return { kind: 'rate_limit', event: 'llm.anthropic_rate_limited', severity: 'warn' };
  }
  if (err instanceof APIError) {
    if (err.status === 529 || err.type === 'overloaded_error') {
      return { kind: 'overloaded', event: 'llm.anthropic_overloaded', severity: 'warn' };
    }
    if (err.status === 402 || err.type === 'billing_error') {
      return { kind: 'quota', event: 'llm.anthropic_credit_exhausted', severity: 'error' };
    }
  }
  if (err instanceof BadRequestError) {
    return { kind: 'bad_request', event: 'llm.anthropic_invalid_request', severity: 'error' };
  }
  return { kind: 'unknown', event: 'llm.anthropic_failed', severity: 'error' };
}

async function wrapError(err: unknown, model: string): Promise<LlmProviderError> {
  const { kind, event, severity } = classify(err);
  const apiError = err instanceof APIError ? err : undefined;
  const status = typeof apiError?.status === 'number' ? apiError.status : undefined;
  await logger[severity]({
    event,
    model,
    kind,
    status: status ?? null,
    errorType: apiError?.type ?? null,
    requestId: apiError?.requestID ?? null,
    errorClass: err instanceof Error ? err.constructor.name : typeof err,
    error: err instanceof Error ? err.message : String(err),
  });
  return new LlmProviderError({ kind, status, cause: err });
}

export function createAnthropicLlmProvider(options: AnthropicLlmProviderOptions): LlmProvider {
  const { client, model } = options;
  // 表に無いモデルで none を指定したら、ここ（生成時）で throw する。
  const thinking = toAnthropicThinking(options.effort, model);
  const defaultMaxTokens = options.defaultMaxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const body = buildAnthropicMessagesBody(request, { model, thinking, defaultMaxTokens });

      let message: AnthropicMessageLike;
      try {
        message = await client.messages.create(body);
      } catch (err) {
        throw await wrapError(err, model);
      }

      if (message.stop_reason === 'refusal') {
        await logger.warn({
          event: 'llm.anthropic_refusal',
          model,
          category: message.stop_details?.category ?? null,
        });
      }
      return toAnthropicGenerateResult(message, request, model);
    },
  };
}

export interface DefaultAnthropicLlmProviderParams {
  apiKey: string;
  baseUrl?: string;
  model: string;
  effort: LlmEffort;
  /** ミリ秒。既定は 30,000。 */
  timeoutMs?: number;
  /** 既定は 1。 */
  maxRetries?: number;
  defaultMaxTokens?: number;
}

/**
 * 本番用: 公式 SDK のクライアントでアダプタを作る（env は呼び出し側が読んで渡す）。
 * 接続先（baseURL）・キー（apiKey / authToken）・webhookKey は明示的に渡す（未指定は null で、
 * SDK の env 既定値 ANTHROPIC_BASE_URL・ANTHROPIC_AUTH_TOKEN などを使わせない）。
 * ただし SDK は custom headers と log の env（ANTHROPIC_CUSTOM_HEADERS / ANTHROPIC_LOG）は読む。
 * なお ANTHROPIC_BASE_URL はアプリ自身が env.ts で読んで baseUrl に渡す（接続先のホストは
 * `llm.provider_selected` の endpointHost に出る）。
 */
export function createDefaultAnthropicLlmProvider(
  params: DefaultAnthropicLlmProviderParams,
): LlmProvider {
  if (params.apiKey.trim() === '') {
    throw new Error('Anthropic の API キーが空です（ANTHROPIC_API_KEY を設定してください）');
  }
  const client = new Anthropic({
    apiKey: params.apiKey,
    authToken: null,
    baseURL: params.baseUrl ?? null,
    webhookKey: null,
    timeout: params.timeoutMs ?? DEFAULT_ANTHROPIC_TIMEOUT_MS,
    maxRetries: params.maxRetries ?? DEFAULT_ANTHROPIC_MAX_RETRIES,
  });
  return createAnthropicLlmProvider({
    client,
    model: params.model,
    effort: params.effort,
    defaultMaxTokens: params.defaultMaxTokens,
  });
}
