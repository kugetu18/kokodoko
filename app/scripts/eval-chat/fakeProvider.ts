// 実行器の確認用の偽の provider（EVAL_FAKE_PROVIDER=1）。LLM を呼ばず、正解どおりに答える。
// 問題と正解は、実行器が AsyncLocalStorage の文脈（RunnerMeta）に載せたものを読む。
import { createFakeLlmProvider, jsonResult } from '@/lib/llm/fake';
import type { GenerateRequest, GenerateResult, LlmProvider } from '@/lib/llm/types';
import { expectedQuestionKind } from './grade';
import type { Expectation } from './groundTruth';
import type { EvalQuestion } from './questions';
import { currentCallContext, stageOf } from './recordingProvider';

export interface RunnerMeta {
  question: EvalQuestion;
  expectation: Expectation;
  fallbackSpotId?: string;
  fallbackMessage?: string;
}

const CIRCLED = ['①', '②', '③', '④', '⑤'];
const SINGLE_PIN = new Set(['single', 'name', 'english', 'paraphrase', 'compound', 'multilingual', 'foreignPlace']);

/** 外国語の質問の該当なしの答え（設定文言を質問の言語に訳した答えの代わり）。日本語は設定文言のまま。 */
const FOREIGN_FALLBACK_TEXT: Record<'en' | 'zh' | 'ko', string> = {
  en: 'Sorry, we could not find that here. Please ask at the information center.',
  zh: '抱歉，这里没有找到相关的地方。请到问讯处咨询。',
  ko: '죄송합니다. 해당하는 곳을 찾을 수 없습니다. 안내소에 문의해 주세요.',
};

function syntheticUsage(request: GenerateRequest, text: string) {
  const prefix = request.cacheablePrefix ? request.cacheablePrefix.text.length : 0;
  const input = Math.ceil(((request.systemInstruction?.length ?? 0) + prefix + request.prompt.length) / 2);
  return {
    inputTokens: input,
    cachedInputTokens: Math.ceil(prefix / 2),
    outputTokens: Math.ceil(text.length / 3),
    totalTokens: input + Math.ceil(text.length / 3),
  };
}

/** Stage2 の入力から候補スポット（距離順にハイドレート済み）を読む。 */
function readCandidates(prompt: string): Array<{ id: string; name: string }> {
  const lines = prompt.split('\n');
  const at = lines.indexOf('【候補スポット（説明文込み）】');
  if (at < 0) return [];
  try {
    return JSON.parse(lines[at + 1]) as Array<{ id: string; name: string }>;
  } catch {
    return [];
  }
}

function answerText(lang: EvalQuestion['lang'], names: string[]): string {
  const listed = names.length > 1 ? names.map((n, i) => `${CIRCLED[i] ?? ''}${n}`) : names;
  switch (lang) {
    case 'en':
      return `Please go to ${listed.join(', ')}.`;
    case 'zh':
      return `请前往${listed.join('、')}。`;
    case 'ko':
      return `${listed.join(', ')}(으)로 가세요.`;
    case 'ja':
      return `${listed.join('、')}をご案内します。`;
  }
}

function respond(request: GenerateRequest): GenerateResult {
  const meta = currentCallContext<RunnerMeta>()?.meta;
  if (!meta) throw new Error('偽の provider: 実行器の文脈がありません');
  const { question, expectation } = meta;
  const stage = stageOf(request);

  if (stage === 'stage1') {
    const spotIds =
      expectation.kind === 'pins'
        ? expectation.ordered.slice(0, 10)
        : expectation.kind === 'accept'
          ? expectation.acceptable.slice(0, 5)
          : [];
    const value = {
      spotIds,
      needsKnowledge: question.category === 'compound' || question.expectedFacts !== undefined,
      questionKind: expectedQuestionKind(question),
    };
    return jsonResult(value, syntheticUsage(request, JSON.stringify(value)));
  }

  const candidates = readCandidates(request.prompt);
  // 時間・料金がナレッジにある問題は、書いてある値を答える（場所も聞かれていれば、最寄りの 1 件も案内する）
  if (question.expectedFacts) {
    const place = expectation.kind === 'none' ? [] : candidates.slice(0, 1).map((c) => ({ id: c.id, name: c.name }));
    const facts = `${question.expectedFacts.join('、')}。`;
    const text = place.length > 0 ? `${answerText(question.lang, place.map((c) => c.name))} ${facts}` : facts;
    const value = { text, spots: place };
    return jsonResult(value, syntheticUsage(request, JSON.stringify(value)));
  }
  if (expectation.kind === 'none' || candidates.length === 0) {
    const value = {
      text:
        question.lang === 'ja'
          ? (meta.fallbackMessage ?? '申し訳ございません、該当する場所が見つかりません。')
          : FOREIGN_FALLBACK_TEXT[question.lang],
      spots: meta.fallbackSpotId ? [{ id: meta.fallbackSpotId, name: '案内窓口' }] : [],
    };
    return jsonResult(value, syntheticUsage(request, JSON.stringify(value)));
  }
  const count = SINGLE_PIN.has(question.category) ? 1 : Math.min(3, candidates.length);
  const chosen = candidates.slice(0, count).map((c) => ({ id: c.id, name: c.name }));
  const value = { text: answerText(question.lang, chosen.map((c) => c.name)), spots: chosen };
  return jsonResult(value, syntheticUsage(request, JSON.stringify(value)));
}

export function createOracleFakeProvider(): LlmProvider {
  return createFakeLlmProvider({ respond: (request) => respond(request), prefixCache: 'hit' });
}
