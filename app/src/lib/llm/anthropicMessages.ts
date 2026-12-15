/**
 * Anthropic（Messages API）アダプタの純関数部分。`@anthropic-ai/sdk` を import しない。
 *
 * - 本文の組み立て（system 配列・プロンプトキャッシュのブレークポイント・thinking・output_config）
 * - 応答の変換（text・finishReason・usage・prefixCache）
 *
 * リクエストと応答の型は、このアダプタが使う部分だけを構造的に定義する。
 * SDK の型との突き合わせは anthropicLlmProvider.ts（SDK を import してよい唯一のファイル）で行う。
 *
 * 本文の形:
 *   | 条件                             | system                                                          |
 *   | 前置あり                         | [systemInstruction + '\n\n', prefix.text（cache_control 付き）] |
 *   | 前置あり・systemInstruction なし | [prefix.text（cache_control 付き）]                             |
 *   | 前置なし                         | [systemInstruction]（無ければ system を省く）                   |
 *   messages は常に user の 1 件（prompt のテキストブロック 1 つ）。
 *   temperature / top_p / top_k、tools、tool_choice、assistant のプレフィル、budget_tokens、metadata は送らない。
 */
import type { AnthropicThinking, AnthropicThinkingMapping } from './effort';
import { buildPrefixRef, inferPrefixCacheStatus } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type {
  FinishReason,
  GenerateRequest,
  GenerateResult,
  PrefixCacheStatus,
  TokenUsage,
} from './types';

/** max_tokens の既定値（request.maxOutputTokens が無いとき）。thinking もこの上限を消費する。 */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;

/** プロンプトキャッシュのブレークポイント（TTL は既定の 5 分。1 時間 TTL は使わない）。 */
export interface AnthropicCacheControl {
  type: 'ephemeral';
}

export interface AnthropicTextBlockParam {
  type: 'text';
  text: string;
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicUserMessageParam {
  role: 'user';
  content: AnthropicTextBlockParam[];
}

export interface AnthropicJsonSchemaFormat {
  type: 'json_schema';
  schema: Record<string, unknown>;
}

export interface AnthropicOutputConfig {
  effort: AnthropicThinkingMapping['effort'];
  /** output が json のときだけ付く。 */
  format?: AnthropicJsonSchemaFormat;
}

/** messages.create に渡す本文（このアダプタが送るものだけ）。 */
export interface AnthropicMessagesBody {
  model: string;
  max_tokens: number;
  /** 送るブロックが無いときは省く。 */
  system?: AnthropicTextBlockParam[];
  messages: AnthropicUserMessageParam[];
  thinking: AnthropicThinking;
  output_config: AnthropicOutputConfig;
}

/** messages.create の応答のうち、このアダプタが読む部分。 */
export interface AnthropicMessageLike {
  content?: ReadonlyArray<{ type: string; text?: string }> | null;
  stop_reason?: string | null;
  stop_details?: { category?: string | null } | null;
  usage?: AnthropicUsageLike | null;
}

export interface AnthropicUsageLike {
  /** 非キャッシュ分の入力だけ（キャッシュ読み・書きを含まない）。 */
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  /** thinking を含む（課金される出力の全体）。 */
  output_tokens?: number | null;
  /** thinking_tokens は output_tokens のうち推論の分。無い・null の応答もある。 */
  output_tokens_details?: { thinking_tokens?: number | null } | null;
}

export interface AnthropicBodyConfig {
  model: string;
  /** effort.ts の toAnthropicThinking の結果（provider の生成時に 1 回だけ求める）。 */
  thinking: AnthropicThinkingMapping;
  /** request.maxOutputTokens が無いときの max_tokens。 */
  defaultMaxTokens: number;
}

/** 空文字・空白のみは「無い」とみなす（空の text ブロックを送らない）。openAiResponses.ts の判定と同じ。 */
function hasText(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

function buildSystem(request: GenerateRequest): AnthropicTextBlockParam[] | undefined {
  const { systemInstruction, cacheablePrefix } = request;
  if (cacheablePrefix) {
    const prefixBlock: AnthropicTextBlockParam = {
      type: 'text',
      text: cacheablePrefix.text,
      cache_control: { type: 'ephemeral' },
    };
    // 最後以外のブロックの末尾に空行を足す（常に同じ文字列になるので、キャッシュの一致は崩れない）。
    return hasText(systemInstruction)
      ? [{ type: 'text', text: `${systemInstruction}\n\n` }, prefixBlock]
      : [prefixBlock];
  }
  return hasText(systemInstruction) ? [{ type: 'text', text: systemInstruction }] : undefined;
}

/** GenerateRequest → messages.create の本文。 */
export function buildAnthropicMessagesBody(
  request: GenerateRequest,
  config: AnthropicBodyConfig,
): AnthropicMessagesBody {
  const outputConfig: AnthropicOutputConfig = { effort: config.thinking.effort };
  if (request.output.format === 'json') {
    outputConfig.format = { type: 'json_schema', schema: toStrictJsonSchema(request.output.schema) };
  }
  const body: AnthropicMessagesBody = {
    model: config.model,
    max_tokens: request.maxOutputTokens ?? config.defaultMaxTokens,
    messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }] }],
    thinking: { ...config.thinking.thinking },
    output_config: outputConfig,
  };
  const system = buildSystem(request);
  if (system) body.system = system;
  return body;
}

/** content のうち type === 'text' のブロックだけを順に連結する（thinking などは飛ばす。位置では読まない）。 */
export function extractAnthropicText(content: AnthropicMessageLike['content']): string {
  if (!content) return '';
  let text = '';
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
  }
  return text;
}

export function toAnthropicFinishReason(stopReason: string | null | undefined): FinishReason | null {
  if (stopReason == null) return null;
  switch (stopReason) {
    case 'end_turn':
      return 'stop';
    // コンテキストの上限で止まった場合も、出力が打ち切られた扱いにする（chat.max_tokens_truncated を出す）。
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    case 'refusal':
      return 'safety';
    default:
      return 'other';
  }
}

/**
 * usage → TokenUsage。input_tokens は非キャッシュ分だけなので、キャッシュ読み・書きを足し戻す。
 * output_tokens は thinking を含む課金される出力の全体で、推論の扱いは 2 通り:
 * - output_tokens_details.thinking_tokens が有限の数値なら、推論を分離する
 *   （reasoningTokens = thinking_tokens、outputTokens = max(0, output_tokens − thinking_tokens)、
 *   reasoningIncludedInOutput は付けない）。
 * - 無い・null なら分けられないので、outputTokens = output_tokens、reasoningTokens = 0、
 *   reasoningIncludedInOutput = true。
 * どちらでも outputTokens + reasoningTokens = output_tokens（thinking_tokens ≤ output_tokens の範囲で）。
 * totalTokens は inputTokens + output_tokens。
 */
export function toAnthropicTokenUsage(usage: AnthropicMessageLike['usage']): TokenUsage | null {
  if (!usage) return null;
  const uncached = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const inputTokens = uncached + cacheRead + cacheWrite;
  const common = {
    inputTokens,
    toolInputTokens: 0,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    totalTokens: inputTokens + output,
  };
  const thinking = usage.output_tokens_details?.thinking_tokens;
  if (typeof thinking === 'number' && Number.isFinite(thinking)) {
    return {
      ...common,
      outputTokens: Math.max(0, output - thinking),
      reasoningTokens: thinking,
    };
  }
  return {
    ...common,
    outputTokens: output,
    reasoningTokens: 0,
    reasoningIncludedInOutput: true,
  };
}

/** cacheablePrefix を渡したときだけ返す。状態は usage から推定し、ref は前置内容から作る。 */
export function toAnthropicPrefixCache(
  request: GenerateRequest,
  model: string,
  usage: TokenUsage | null,
): { status: PrefixCacheStatus; ref: string | null } | undefined {
  const prefix = request.cacheablePrefix;
  if (!prefix) return undefined;
  return {
    status: inferPrefixCacheStatus(usage),
    ref: buildPrefixRef(prefix.key, request.systemInstruction, prefix.text, model),
  };
}

/** 応答 → GenerateResult。 */
export function toAnthropicGenerateResult(
  message: AnthropicMessageLike,
  request: GenerateRequest,
  model: string,
): GenerateResult {
  const usage = toAnthropicTokenUsage(message.usage);
  const result: GenerateResult = {
    text: extractAnthropicText(message.content),
    finishReason: toAnthropicFinishReason(message.stop_reason),
    usage,
  };
  const prefixCache = toAnthropicPrefixCache(request, model, usage);
  if (prefixCache) result.prefixCache = prefixCache;
  return result;
}
