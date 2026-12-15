import { describe, expect, it } from 'vitest';
import { createFakeLlmProvider, jsonResult } from './fake';
import type { GenerateRequest } from './types';

const textReq = (prompt: string): GenerateRequest => ({ prompt, output: { format: 'text' } });

describe('createFakeLlmProvider', () => {
  it('respond の index で応答を切り替え、文字列は text として返す', async () => {
    const llm = createFakeLlmProvider({
      respond: (_req, index) => (index === 0 ? jsonResult({ stage: 1 }) : `stage2-${index}`),
    });
    const first = await llm.generate(textReq('a'));
    const second = await llm.generate(textReq('b'));
    expect(JSON.parse(first.text)).toEqual({ stage: 1 });
    expect(second).toEqual({ text: 'stage2-1', finishReason: 'stop', usage: null });
  });

  it('Error を返すと reject する', async () => {
    const llm = createFakeLlmProvider({ respond: () => new Error('boom') });
    await expect(llm.generate(textReq('a'))).rejects.toThrow('boom');
  });

  it('配列で渡した応答の数を超えて呼ぶと Error で reject する', async () => {
    const llm = createFakeLlmProvider({ respond: ['one', jsonResult([])] });
    await expect(llm.generate(textReq('a'))).resolves.toMatchObject({ text: 'one' });
    await expect(llm.generate(textReq('b'))).resolves.toMatchObject({ text: '[]' });
    await expect(llm.generate(textReq('c'))).rejects.toThrow(/想定外の呼び出し/);
    expect(llm.calls).toHaveLength(3);
  });

  it('受け取ったリクエストを calls に順に記録する', async () => {
    const llm = createFakeLlmProvider({ respond: () => 'ok' });
    const req1: GenerateRequest = {
      systemInstruction: 'SYS',
      prompt: 'Q1',
      output: { format: 'json', schema: { type: 'string' } },
      temperature: 0.1,
    };
    await llm.generate(req1);
    await llm.generate(textReq('Q2'));
    expect(llm.calls).toEqual([req1, textReq('Q2')]);
  });

  it("cacheablePrefix があれば prefixCache は既定で 'unsupported'、無ければ付けない", async () => {
    const llm = createFakeLlmProvider({ respond: () => 'ok' });
    const withPrefix = await llm.generate({
      ...textReq('Q'),
      cacheablePrefix: { key: 'area:a1:v1', text: 'P' },
    });
    expect(withPrefix.prefixCache).toEqual({ status: 'unsupported', ref: null });
    const without = await llm.generate(textReq('Q'));
    expect('prefixCache' in without).toBe(false);
  });

  it('prefixCache オプションで状態を指定できる', async () => {
    const llm = createFakeLlmProvider({ respond: () => jsonResult({}), prefixCache: 'failed' });
    const result = await llm.generate({
      ...textReq('Q'),
      cacheablePrefix: { key: 'k', text: 'P' },
    });
    expect(result.prefixCache).toEqual({ status: 'failed', ref: null });
  });
});

describe('jsonResult', () => {
  it('JSON 文字列・stop・usage（省略項目は 0）を返す', () => {
    expect(jsonResult({ a: 1 }, { inputTokens: 10, totalTokens: 12 })).toEqual({
      text: '{"a":1}',
      finishReason: 'stop',
      usage: {
        inputTokens: 10,
        outputTokens: 0,
        reasoningTokens: 0,
        toolInputTokens: 0,
        cachedInputTokens: 0,
        totalTokens: 12,
      },
    });
  });
});
