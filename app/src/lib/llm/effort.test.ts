import { describe, expect, it } from 'vitest';
import { parseLlmEffort, toAnthropicThinking, toGeminiThinking, toOpenAiReasoning } from './effort';

describe('parseLlmEffort', () => {
  it('未設定・空文字は none', () => {
    expect(parseLlmEffort(undefined)).toBe('none');
    expect(parseLlmEffort('')).toBe('none');
    expect(parseLlmEffort('  ')).toBe('none');
  });

  it.each(['none', 'low', 'medium', 'high'] as const)('%s をそのまま返す', (value) => {
    expect(parseLlmEffort(value)).toBe(value);
    expect(parseLlmEffort(` ${value} `)).toBe(value);
  });

  it.each(['xhigh', 'max', 'minimal', 'NONE', 'off', '0'])('不正値 %s は throw する', (value) => {
    expect(() => parseLlmEffort(value)).toThrow(/LLM_EFFORT/);
  });
});

describe('toOpenAiReasoning', () => {
  it('none は reasoning.effort: none で temperature を送る', () => {
    expect(toOpenAiReasoning('none')).toEqual({ reasoning: { effort: 'none' }, sendTemperature: true });
  });

  it.each(['low', 'medium', 'high'] as const)('%s はそのまま写し、temperature を送らない', (effort) => {
    expect(toOpenAiReasoning(effort)).toEqual({ reasoning: { effort }, sendTemperature: false });
  });
});

describe('toAnthropicThinking', () => {
  it('Haiku の none は thinking disabled ＋ effort low', () => {
    expect(toAnthropicThinking('none', 'claude-haiku-5-5')).toEqual({
      thinking: { type: 'disabled' },
      effort: 'low',
    });
  });

  it('Sonnet の none は thinking between_tools ＋ effort low', () => {
    expect(toAnthropicThinking('none', 'claude-sonnet-5-5')).toEqual({
      thinking: { type: 'between_tools' },
      effort: 'low',
    });
  });

  it.each(['claude-opus-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'gpt-6-luna'])(
    '表に無いモデル（%s）で none は throw する',
    (model) => {
      expect(() => toAnthropicThinking('none', model)).toThrow(`"${model}"`);
    },
  );

  it('モデル ID は完全一致で引く（接頭辞・日付付きの ID・大文字小文字の違いは当たらない）', () => {
    for (const model of ['claude-haiku-5-5-20260101', 'claude-sonnet-5-5x', 'Claude-Haiku-5-5', ' claude-haiku-5-5']) {
      expect(() => toAnthropicThinking('none', model)).toThrow(/LLM_EFFORT=none/);
    }
  });

  it.each([
    ['low', 'claude-haiku-5-5'],
    ['medium', 'claude-haiku-5-5'],
    ['high', 'claude-sonnet-5-5'],
    ['low', 'claude-sonnet-5-5'],
  ] as const)('%s（%s）は adaptive ＋ そのままの effort', (effort, model) => {
    expect(toAnthropicThinking(effort, model)).toEqual({ thinking: { type: 'adaptive' }, effort });
  });

  it('表に無いモデルでも none 以外は adaptive になる', () => {
    expect(toAnthropicThinking('medium', 'claude-opus-5')).toEqual({
      thinking: { type: 'adaptive' },
      effort: 'medium',
    });
  });

  it('呼ぶたびに別のオブジェクトを返す（表を書き換えられない）', () => {
    const a = toAnthropicThinking('none', 'claude-haiku-5-5');
    a.thinking = { type: 'adaptive' };
    expect(toAnthropicThinking('none', 'claude-haiku-5-5').thinking).toEqual({ type: 'disabled' });
  });
});

describe('toGeminiThinking', () => {
  it.each([
    ['gemini-2.5-flash', 'none', { thinkingBudget: 0 }],
    ['gemini-2.5-flash', 'low', { thinkingBudget: 1024 }],
    ['gemini-2.5-flash', 'medium', { thinkingBudget: 8192 }],
    ['gemini-2.5-flash', 'high', { thinkingBudget: 24576 }],
    ['gemini-2.5-flash-lite', 'none', { thinkingBudget: 0 }],
    ['gemini-2.5-flash-lite', 'low', { thinkingBudget: 1024 }],
    ['gemini-2.5-flash-lite', 'medium', { thinkingBudget: 8192 }],
    ['gemini-2.5-flash-lite', 'high', { thinkingBudget: 24576 }],
    ['gemini-3.5-flash-lite', 'none', { thinkingLevel: 'MINIMAL' }],
    ['gemini-3.5-flash-lite', 'low', { thinkingLevel: 'LOW' }],
    ['gemini-3.5-flash-lite', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.5-flash-lite', 'high', { thinkingLevel: 'HIGH' }],
    ['gemini-3.5-flash', 'none', { thinkingLevel: 'MINIMAL' }],
    ['gemini-3.5-flash', 'low', { thinkingLevel: 'LOW' }],
    ['gemini-3.5-flash', 'medium', { thinkingLevel: 'MEDIUM' }],
    ['gemini-3.5-flash', 'high', { thinkingLevel: 'HIGH' }],
  ] as const)('%s の %s は %o', (model, effort, expected) => {
    expect(toGeminiThinking(effort, model)).toEqual(expected);
  });

  it.each(['gemini-2.5-pro', 'gemini-3.5-pro', 'gemini-2.0-flash', 'claude-haiku-5-5', 'gpt-6-luna'])(
    '表に無いモデル（%s）は effort によらず throw する',
    (model) => {
      for (const effort of ['none', 'low', 'medium', 'high'] as const) {
        expect(() => toGeminiThinking(effort, model)).toThrow(`"${model}"`);
      }
    },
  );

  it('throw の文言は effort と対応するモデルを示す', () => {
    expect(() => toGeminiThinking('medium', 'gemini-2.5-pro')).toThrow(
      'LLM_EFFORT=medium は、モデル "gemini-2.5-pro" では Gemini の thinking への写像がありません' +
        '（対応するモデル: gemini-2.5-flash, gemini-2.5-flash-lite, gemini-3.5-flash-lite, gemini-3.5-flash。' +
        'モデル ID の完全一致）。写像の表（effort.ts）に追加してください。',
    );
  });

  it('モデル ID は完全一致で引く（接頭辞・接尾辞・大文字小文字の違いは当たらない）', () => {
    for (const model of [
      'gemini-2.5-flash-001',
      'gemini-2.5-flash-preview-09-2025',
      'gemini-2.5',
      'Gemini-2.5-Flash',
      ' gemini-2.5-flash',
      'gemini-3.5-flash-lite-preview',
    ]) {
      expect(() => toGeminiThinking('none', model)).toThrow(/Gemini の thinking への写像がありません/);
    }
  });

  it('呼ぶたびに別のオブジェクトを返す（表を書き換えられない）', () => {
    const a = toGeminiThinking('none', 'gemini-2.5-flash') as { thinkingBudget: number };
    a.thinkingBudget = 999;
    expect(toGeminiThinking('none', 'gemini-2.5-flash')).toEqual({ thinkingBudget: 0 });
  });
});
