// Stage1 / Stage2 の AI 出力の構造化スキーマと、その出力（JSON 文字列）を検証しながら
// 型付きの値へ変換する関数。不正な入力は例外にせず null を返す。
import type { JsonSchema } from '@/lib/llm/types';
import { normalizeQuestionKind } from './questionKind';
import type { AiSpotMention, Stage1Result } from './types';

/**
 * Stage1 の出力スキーマ: { spotIds: string[], needsKnowledge: boolean, questionKind: string }。
 * JsonSchema は選択肢を指定できないので、questionKind は文字列で受け、parseStage1 で決まった値にそろえる。
 */
export const STAGE1_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    spotIds: { type: 'array', items: { type: 'string' } },
    needsKnowledge: { type: 'boolean' },
    questionKind: { type: 'string' },
  },
  required: ['spotIds', 'needsKnowledge', 'questionKind'],
};

/** Stage2 の出力スキーマ: { text: string, spots: { id: string, name: string }[] }。 */
export const STAGE2_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    spots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
        required: ['id', 'name'],
      },
    },
  },
  required: ['text', 'spots'],
};

export function parseStage1(raw: string): Stage1Result | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      spotIds?: unknown;
      needsKnowledge?: unknown;
      questionKind?: unknown;
    };
    const spotIds = Array.isArray(parsed.spotIds)
      ? parsed.spotIds.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    const needsKnowledge = parsed.needsKnowledge === true;
    return { spotIds, needsKnowledge, questionKind: normalizeQuestionKind(parsed.questionKind) };
  } catch {
    return null;
  }
}

export function parseStage2(raw: string): { text: string; spots: AiSpotMention[] } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { text?: unknown; spots?: unknown };
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    const spots: AiSpotMention[] = Array.isArray(parsed.spots)
      ? parsed.spots
          .map((item) => {
            if (typeof item !== 'object' || item === null) return null;
            const obj = item as { id?: unknown; name?: unknown };
            if (typeof obj.id !== 'string' || obj.id.length === 0) return null;
            if (typeof obj.name !== 'string' || obj.name.length === 0) return null;
            return { id: obj.id, name: obj.name };
          })
          .filter((x): x is AiSpotMention => x !== null)
      : [];
    if (!text) return null;
    return { text, spots };
  } catch {
    return null;
  }
}
