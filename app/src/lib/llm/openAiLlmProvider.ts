/**
 * LlmProvider の OpenAI（Responses API, `openai`）アダプタ。
 *
 * `openai` を import するのは lib/llm 配下ではこのファイル（とそのテスト）だけ。
 * 本文の組み立てと応答の変換は SDK を import しない `openAiResponses.ts` にある。
 *
 * 例外:
 *   - SDK の例外は分類してログを残し、`LlmProviderError`（来館者に返してよい中立の文言）に包み直す。
 *     SDK の文言（課金の状態や組織の情報を含みうる）はログにだけ出す。
 *     | 例外                                   | kind        | ログ                              |
 *     | 429 で code/type が insufficient_quota | quota       | llm.openai_quota_exhausted（ERROR）  |
 *     | 429 のその他（レート超過）             | rate_limit  | llm.openai_rate_limited（WARNING）   |
 *     | 400                                    | bad_request | llm.openai_bad_request（ERROR）      |
 *     | timeout                                | timeout     | llm.openai_timeout（WARNING）        |
 *     | その他                                 | unknown     | llm.openai_request_failed（ERROR）   |
 *   - HTTP 200 でも status が failed なら、llm.openai_response_failed（ERROR）を残して throw する。
 *   - refusal・content_filter（finishReason が safety）は llm.openai_refusal（WARNING）を残し、結果はそのまま返す。
 */
import OpenAI, {
  APIConnectionTimeoutError,
  APIError,
  BadRequestError,
  RateLimitError,
  type ClientOptions,
} from 'openai';
import { logger } from '@/lib/logger';
import { LlmProviderError, type LlmProviderErrorKind } from './errors';
import {
  buildResponsesBody,
  toOpenAiResult,
  type OpenAiResponseLike,
  type OpenAiResponsesBody,
} from './openAiResponses';
import type { GenerateRequest, GenerateResult, LlmEffort, LlmProvider } from './types';

/** 既定の timeout（ミリ秒）と再試行の回数。 */
export const DEFAULT_OPENAI_TIMEOUT_MS = 20_000;
export const DEFAULT_OPENAI_MAX_RETRIES = 1;

/** SDK（OpenAI）のうち、このアダプタが使う部分。本物の OpenAI も代入できる。 */
export interface OpenAiClientLike {
  responses: {
    create(body: OpenAiResponsesBody): Promise<OpenAiResponseLike>;
  };
}

export interface OpenAiLlmProviderOptions {
  client: OpenAiClientLike;
  model: string;
  effort: LlmEffort;
  /** リクエストに maxOutputTokens が無いときの `max_output_tokens`。既定は 4,096。 */
  defaultMaxTokens?: number;
}

interface ClassifiedError {
  kind: LlmProviderErrorKind;
  status: number | undefined;
}

/** SDK の例外を分類してログを残す。 */
async function classifyAndLog(err: unknown, model: string): Promise<ClassifiedError> {
  const detail =
    err instanceof APIError
      ? {
          status: err.status,
          code: err.code ?? null,
          type: err.type ?? null,
          requestId: err.requestID ?? null,
        }
      : {};
  const base = {
    model,
    ...detail,
    error: err instanceof Error ? err.message : String(err),
  };

  if (err instanceof APIConnectionTimeoutError) {
    await logger.warn({ event: 'llm.openai_timeout', ...base });
    return { kind: 'timeout', status: undefined };
  }
  if (err instanceof RateLimitError) {
    if (err.code === 'insufficient_quota' || err.type === 'insufficient_quota') {
      await logger.error({ event: 'llm.openai_quota_exhausted', ...base });
      return { kind: 'quota', status: err.status };
    }
    await logger.warn({ event: 'llm.openai_rate_limited', ...base });
    return { kind: 'rate_limit', status: err.status };
  }
  if (err instanceof BadRequestError) {
    await logger.error({ event: 'llm.openai_bad_request', ...base });
    return { kind: 'bad_request', status: err.status };
  }
  await logger.error({ event: 'llm.openai_request_failed', ...base });
  return { kind: 'unknown', status: err instanceof APIError ? err.status : undefined };
}

export function createOpenAiLlmProvider(options: OpenAiLlmProviderOptions): LlmProvider {
  const { client, model, effort, defaultMaxTokens } = options;

  return {
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const body = buildResponsesBody(request, { model, effort, defaultMaxTokens });

      let response: OpenAiResponseLike;
      try {
        response = await client.responses.create(body);
      } catch (err) {
        const { kind, status } = await classifyAndLog(err, model);
        throw new LlmProviderError({ kind, status, cause: err });
      }

      if (response.status === 'failed') {
        const code = response.error?.code ?? null;
        await logger.error({
          event: 'llm.openai_response_failed',
          model,
          responseId: response.id ?? null,
          code,
          error: response.error?.message ?? null,
        });
        throw new LlmProviderError({
          kind: code === 'rate_limit_exceeded' ? 'rate_limit' : 'unknown',
        });
      }

      const result = toOpenAiResult(response, body);
      if (result.finishReason === 'safety') {
        await logger.warn({
          event: 'llm.openai_refusal',
          model,
          responseId: response.id ?? null,
          status: response.status ?? null,
          reason: response.incomplete_details?.reason ?? 'refusal',
        });
      }
      return result;
    },
  };
}

export interface DefaultOpenAiLlmProviderParams {
  apiKey: string;
  /** 未指定なら SDK の既定（https://api.openai.com/v1）。環境変数 OPENAI_BASE_URL は読まない。 */
  baseUrl?: string;
  model: string;
  effort: LlmEffort;
  /** 既定 20,000 ms。 */
  timeoutMs?: number;
  /** 既定 1。 */
  maxRetries?: number;
}

/**
 * `new OpenAI(...)` に渡す設定。接続先・キー・組織などは明示的に渡す（OPENAI_BASE_URL / OPENAI_ORG_ID /
 * OPENAI_PROJECT_ID / OPENAI_ADMIN_KEY / OPENAI_WEBHOOK_SECRET / OPENAI_LOG に当たる項目。null は「指定なし」で、
 * env の既定値を使わせない）。ただし SDK は custom headers の env（OPENAI_CUSTOM_HEADERS）は読む。
 * なお OPENAI_BASE_URL はアプリ自身が env.ts で読んで baseUrl に渡す（接続先のホストは
 * `llm.provider_selected` の endpointHost に出る）。
 */
export function buildOpenAiClientOptions(params: DefaultOpenAiLlmProviderParams): ClientOptions {
  return {
    apiKey: params.apiKey,
    baseURL: params.baseUrl ?? null,
    organization: null,
    project: null,
    adminAPIKey: null,
    webhookSecret: null,
    logLevel: 'warn',
    timeout: params.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS,
    maxRetries: params.maxRetries ?? DEFAULT_OPENAI_MAX_RETRIES,
  };
}

/** 本番用: OpenAI の SDK クライアントでアダプタを作る（env は呼び出し側が読む。ここでは読まない）。 */
export function createDefaultOpenAiLlmProvider(params: DefaultOpenAiLlmProviderParams): LlmProvider {
  return createOpenAiLlmProvider({
    client: new OpenAI(buildOpenAiClientOptions(params)),
    model: params.model,
    effort: params.effort,
  });
}
