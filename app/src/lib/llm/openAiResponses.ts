/**
 * OpenAI（Responses API）アダプタの純関数。SDK（`openai`）は型も含めて import しない。
 *
 * - 本文の組み立て（`buildResponsesBody`）
 * - 応答から text・finishReason・usage・prefixCache への変換（`toOpenAiResult` ほか）
 *
 * リクエストと応答の型はこのファイルで構造的に定義する。フィールド名は openai@7.32.0 の型定義
 * （`resources/responses/responses.d.ts`）に合わせてあり、本文が SDK の
 * `ResponseCreateParamsNonStreaming` に代入できることは `openAiLlmProvider.test.ts` の typecheck で確かめる。
 *
 * プロンプトキャッシュ:
 *   - `prompt_cache_options: { mode: 'explicit' }` を常に送る（暗黙のブレークポイントを作らせない）。
 *   - 前置（cacheablePrefix）があるときだけ、前置の developer メッセージの最後の `input_text` に
 *     `prompt_cache_breakpoint: { mode: 'explicit' }` を付け、`prompt_cache_key` に `buildPrefixRef` の値を送る。
 *   - 前置が無ければブレークポイントも `prompt_cache_key` も付けない（キャッシュを使わない。書き込み料も出ない）。
 *   - `CacheablePrefix.ttlSeconds` は使わない（TTL は `prompt_cache_options.ttl` の既定 30 分）。
 */
import { toOpenAiReasoning } from './effort';
import { buildPrefixRef, inferPrefixCacheStatus } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type {
  FinishReason,
  GenerateRequest,
  GenerateResult,
  LlmEffort,
  PrefixCacheStatus,
  TokenUsage,
} from './types';

/** `text.format.name` に使う固定名（英数字・`_`・`-` で 64 文字以内）。 */
export const OPENAI_SCHEMA_NAME = 'output';

/** `max_output_tokens` の既定（推論を含む上限）。リクエストの maxOutputTokens が優先する。 */
export const DEFAULT_OPENAI_MAX_OUTPUT_TOKENS = 4096;

// ---- リクエスト ----

export interface OpenAiPromptCacheBreakpoint {
  mode: 'explicit';
}

export interface OpenAiInputText {
  type: 'input_text';
  text: string;
  /** 再利用する前置の終わりの印。前置の最後のブロックにだけ付ける。 */
  prompt_cache_breakpoint?: OpenAiPromptCacheBreakpoint;
}

export interface OpenAiInputMessage {
  role: 'developer' | 'user';
  content: OpenAiInputText[];
}

export interface OpenAiJsonSchemaFormat {
  type: 'json_schema';
  name: string;
  strict: true;
  schema: Record<string, unknown>;
}

/** Responses API（`POST /responses`、非ストリーミング）に送る本文。 */
export interface OpenAiResponsesBody {
  model: string;
  input: OpenAiInputMessage[];
  store: false;
  prompt_cache_options: { mode: 'explicit' };
  /** 前置があるときだけ。 */
  prompt_cache_key?: string;
  /** output.format が json のときだけ。 */
  text?: { format: OpenAiJsonSchemaFormat };
  reasoning: { effort: LlmEffort };
  /** effort が none で、かつリクエストに temperature があるときだけ。 */
  temperature?: number;
  max_output_tokens: number;
}

export interface BuildResponsesBodyOptions {
  model: string;
  effort: LlmEffort;
  /** リクエストに maxOutputTokens が無いときの `max_output_tokens`。既定は DEFAULT_OPENAI_MAX_OUTPUT_TOKENS。 */
  defaultMaxTokens?: number;
}

function inputText(text: string): OpenAiInputText {
  return { type: 'input_text', text };
}

/** 空文字・空白のみは「無い」とみなす（anthropicMessages.ts の hasText と同じ判定）。 */
function hasText(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/**
 * GenerateRequest → Responses API の本文。
 * input は developer（systemInstruction）→ developer（前置。最後のブロックにブレークポイント）→ user（prompt）。
 * systemInstruction が空文字・空白のみなら、その developer メッセージは省く。
 * `instructions` は使わない（ブレークポイントを置けないため）。
 */
export function buildResponsesBody(
  request: GenerateRequest,
  options: BuildResponsesBodyOptions,
): OpenAiResponsesBody {
  const { model, effort } = options;
  const prefix = request.cacheablePrefix;

  const input: OpenAiInputMessage[] = [];
  if (hasText(request.systemInstruction)) {
    input.push({ role: 'developer', content: [inputText(request.systemInstruction)] });
  }
  if (prefix) {
    input.push({
      role: 'developer',
      content: [{ ...inputText(prefix.text), prompt_cache_breakpoint: { mode: 'explicit' } }],
    });
  }
  input.push({ role: 'user', content: [inputText(request.prompt)] });

  const mapping = toOpenAiReasoning(effort);
  const body: OpenAiResponsesBody = {
    model,
    input,
    store: false,
    prompt_cache_options: { mode: 'explicit' },
    reasoning: { ...mapping.reasoning },
    max_output_tokens:
      request.maxOutputTokens ?? options.defaultMaxTokens ?? DEFAULT_OPENAI_MAX_OUTPUT_TOKENS,
  };
  if (prefix) {
    body.prompt_cache_key = buildPrefixRef(prefix.key, request.systemInstruction, prefix.text, model);
  }
  if (request.output.format === 'json') {
    body.text = {
      format: {
        type: 'json_schema',
        name: OPENAI_SCHEMA_NAME,
        strict: true,
        schema: toStrictJsonSchema(request.output.schema),
      },
    };
  }
  if (mapping.sendTemperature && request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
  return body;
}

// ---- 応答 ----

export interface OpenAiOutputContentLike {
  type: string;
  text?: string;
  refusal?: string;
}

export interface OpenAiOutputItemLike {
  type: string;
  content?: ReadonlyArray<OpenAiOutputContentLike>;
}

export interface OpenAiUsageLike {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
  output_tokens?: number;
  output_tokens_details?: { reasoning_tokens?: number } | null;
  total_tokens?: number;
}

/** Responses API の応答のうち、このアダプタが読む部分。SDK の `Response` も代入できる。 */
export interface OpenAiResponseLike {
  id?: string;
  /** completed / incomplete / failed / cancelled / in_progress / queued */
  status?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
  output?: ReadonlyArray<OpenAiOutputItemLike>;
  usage?: OpenAiUsageLike | null;
}

function messageContents(response: OpenAiResponseLike): OpenAiOutputContentLike[] {
  const out: OpenAiOutputContentLike[] = [];
  for (const item of response.output ?? []) {
    if (item.type !== 'message') continue; // reasoning などの項目は飛ばす
    for (const part of item.content ?? []) out.push(part);
  }
  return out;
}

/** output のうち message の `output_text` を順に連結する（SDK の `output_text` には頼らない）。 */
export function extractOutputText(response: OpenAiResponseLike): string {
  return messageContents(response)
    .filter((part) => part.type === 'output_text')
    .map((part) => part.text ?? '')
    .join('');
}

/** message の本文に refusal があるか。 */
export function hasRefusal(response: OpenAiResponseLike): boolean {
  return messageContents(response).some((part) => part.type === 'refusal');
}

/**
 * status → FinishReason。
 * - completed → stop（本文に refusal があれば safety）
 * - incomplete → max_output_tokens なら max_tokens、content_filter か本文に refusal があれば safety、他は other
 * - status が無い → null
 * - failed は呼び出し側（openAiLlmProvider）が先に throw する。ここでは other（cancelled などと同じ）。
 */
export function toOpenAiFinishReason(response: OpenAiResponseLike): FinishReason | null {
  const { status } = response;
  if (status == null) return null;
  if (status === 'completed') return hasRefusal(response) ? 'safety' : 'stop';
  if (status === 'incomplete') {
    const reason = response.incomplete_details?.reason;
    if (reason === 'max_output_tokens') return 'max_tokens';
    if (reason === 'content_filter' || hasRefusal(response)) return 'safety';
    return 'other';
  }
  return 'other';
}

/**
 * usage → TokenUsage。usage が無ければ null、欠けた項目は 0。
 * - output_tokens は推論を含むので、outputTokens は reasoning を引いて 0 で止める
 *   （課金される出力 = outputTokens + reasoningTokens）。
 * - cacheWriteInputTokens は cache_write_tokens があるときだけ付ける（無ければ undefined）。
 * - reasoningIncludedInOutput は付けない（推論は分離できる）。
 */
export function toOpenAiTokenUsage(
  usage: OpenAiUsageLike | null | undefined,
): TokenUsage | null {
  if (!usage) return null;
  const outputTokens = usage.output_tokens ?? 0;
  const reasoningTokens = usage.output_tokens_details?.reasoning_tokens ?? 0;
  const cacheWrite = usage.input_tokens_details?.cache_write_tokens;
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: Math.max(0, outputTokens - reasoningTokens),
    reasoningTokens,
    toolInputTokens: 0,
    cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
    ...(cacheWrite != null ? { cacheWriteInputTokens: cacheWrite } : {}),
    totalTokens: usage.total_tokens ?? 0,
  };
}

/**
 * 前置を送ったときの prefixCache。前置が無い（`prompt_cache_key` が無い）なら undefined。
 * 状態は usage から推定し（読み > 0 → hit、書き > 0 → created、どちらも 0 → failed）、ref は `prompt_cache_key`。
 */
export function toOpenAiPrefixCache(
  body: OpenAiResponsesBody,
  usage: TokenUsage | null,
): { status: PrefixCacheStatus; ref: string | null } | undefined {
  if (body.prompt_cache_key === undefined) return undefined;
  return { status: inferPrefixCacheStatus(usage), ref: body.prompt_cache_key };
}

/** 応答 → GenerateResult（status failed は呼び出し側で先に throw する）。 */
export function toOpenAiResult(
  response: OpenAiResponseLike,
  body: OpenAiResponsesBody,
): GenerateResult {
  const usage = toOpenAiTokenUsage(response.usage);
  const result: GenerateResult = {
    text: extractOutputText(response),
    finishReason: toOpenAiFinishReason(response),
    usage,
  };
  const prefixCache = toOpenAiPrefixCache(body, usage);
  if (prefixCache) result.prefixCache = prefixCache;
  return result;
}
