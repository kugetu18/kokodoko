/**
 * LLM_EFFORT（中立の推論の強さ）の解釈と、OpenAI / Anthropic / Gemini の表現への写像。SDK を import しない純関数。
 */
import type { LlmEffort } from './types';

const EFFORTS: readonly LlmEffort[] = ['none', 'low', 'medium', 'high'];

/** LLM_EFFORT の生の値を解釈する。未設定（空白のみを含む）は 'none'、不正値は throw。 */
export function parseLlmEffort(raw: string | undefined): LlmEffort {
  if (raw === undefined) return 'none';
  const value = raw.trim();
  if (value === '') return 'none';
  if ((EFFORTS as readonly string[]).includes(value)) return value as LlmEffort;
  throw new Error(
    `LLM_EFFORT の値が不正です（"${raw}"）。${EFFORTS.join(' / ')} のいずれかを指定してください。`,
  );
}

/** OpenAI（Responses API）への写像。 */
export interface OpenAiReasoningMapping {
  reasoning: { effort: LlmEffort };
  /** false なら temperature を送らない（reasoning が有効なとき）。 */
  sendTemperature: boolean;
}

export function toOpenAiReasoning(effort: LlmEffort): OpenAiReasoningMapping {
  return { reasoning: { effort }, sendTemperature: effort === 'none' };
}

/** Anthropic（Messages API）への写像。 */
export type AnthropicThinking =
  | { type: 'disabled' }
  | { type: 'between_tools' }
  | { type: 'adaptive' };

export interface AnthropicThinkingMapping {
  thinking: AnthropicThinking;
  /** `output_config.effort` に入れる値。 */
  effort: 'low' | 'medium' | 'high';
}

/**
 * effort が none のときの thinking。モデル ID の完全一致で決める（接頭辞では旧世代のモデルにも当たるため）。
 * - between_tools は Sonnet 5.5 だけが受け付ける（ほかのモデルは 400）。
 * - Haiku 4.5 は output_config.effort 自体を受け付けない。
 */
const ANTHROPIC_NONE_THINKING: ReadonlyMap<string, AnthropicThinking> = new Map<string, AnthropicThinking>([
  ['claude-haiku-5-5', { type: 'disabled' }],
  ['claude-sonnet-5-5', { type: 'between_tools' }],
]);

/**
 * 表に無いモデルで none を指定したら throw する（黙って送らない）。
 * low / medium / high はモデルによらず adaptive ＋ そのままの effort。
 */
export function toAnthropicThinking(effort: LlmEffort, model: string): AnthropicThinkingMapping {
  if (effort !== 'none') {
    return { thinking: { type: 'adaptive' }, effort };
  }
  const thinking = ANTHROPIC_NONE_THINKING.get(model);
  if (!thinking) {
    throw new Error(
      `LLM_EFFORT=none は、モデル "${model}" では Anthropic の thinking への写像がありません` +
        `（対応するモデル: ${[...ANTHROPIC_NONE_THINKING.keys()].join(', ')}。モデル ID の完全一致）。` +
        'low / medium / high を指定するか、写像の表（effort.ts）に追加してください。',
    );
  }
  return { thinking: { ...thinking }, effort: 'low' };
}

/**
 * Gemini（Vertex AI）への写像。`thinkingConfig` に入れる値。
 * - 2.5 系は thinkingBudget（トークン数。0 で無効）。
 * - 3.x 系は thinkingLevel のみ（thinkingBudget は非推奨で、両方を同時に指定するとエラー）。
 */
export type GeminiThinking =
  | { thinkingBudget: number }
  | { thinkingLevel: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' };

/**
 * モデル ID の完全一致で引く表（接頭辞では旧世代・別系統の -pro / -lite にも当たるため）。4 値すべてを持つ。
 * Gemini は世代によって設定の形（budget か level か）が違い、0 にできないモデルもあるため、
 * Anthropic と違って low 以上も表で決める。
 *
 * 2026-10-14 に公式ページで確認:
 *   https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
 * - gemini-2.5-flash: thinkingBudget の範囲は 1〜24,576。0 で無効。未指定時は自動で最大 8,192。
 * - gemini-2.5-flash-lite: thinkingBudget の範囲は 512〜24,576。0 で無効。未指定時は自動で最大 8,192。
 *   low の 1,024 と medium の 8,192 は、両モデルの範囲内に置いた値。high は上限の 24,576。
 * - 3.x 系（gemini-3.5-flash / gemini-3.5-flash-lite）: thinkingLevel のみ。
 *   gemini-3.5-flash-lite の既定は MINIMAL で、thinking を完全には切れない（none も MINIMAL に写す）。
 */
const GEMINI_THINKING: ReadonlyMap<string, Readonly<Record<LlmEffort, GeminiThinking>>> = new Map<
  string,
  Readonly<Record<LlmEffort, GeminiThinking>>
>([
  [
    'gemini-2.5-flash',
    {
      none: { thinkingBudget: 0 },
      low: { thinkingBudget: 1024 },
      medium: { thinkingBudget: 8192 },
      high: { thinkingBudget: 24576 },
    },
  ],
  [
    'gemini-2.5-flash-lite',
    {
      none: { thinkingBudget: 0 },
      low: { thinkingBudget: 1024 },
      medium: { thinkingBudget: 8192 },
      high: { thinkingBudget: 24576 },
    },
  ],
  [
    'gemini-3.5-flash-lite',
    {
      none: { thinkingLevel: 'MINIMAL' },
      low: { thinkingLevel: 'LOW' },
      medium: { thinkingLevel: 'MEDIUM' },
      high: { thinkingLevel: 'HIGH' },
    },
  ],
  [
    'gemini-3.5-flash',
    {
      none: { thinkingLevel: 'MINIMAL' },
      low: { thinkingLevel: 'LOW' },
      medium: { thinkingLevel: 'MEDIUM' },
      high: { thinkingLevel: 'HIGH' },
    },
  ],
]);

/** 表に無いモデルは effort によらず throw する（黙って送らない・モデルの既定に任せない）。 */
export function toGeminiThinking(effort: LlmEffort, model: string): GeminiThinking {
  const row = GEMINI_THINKING.get(model);
  if (!row) {
    throw new Error(
      `LLM_EFFORT=${effort} は、モデル "${model}" では Gemini の thinking への写像がありません` +
        `（対応するモデル: ${[...GEMINI_THINKING.keys()].join(', ')}。モデル ID の完全一致）。` +
        '写像の表（effort.ts）に追加してください。',
    );
  }
  return { ...row[effort] };
}
