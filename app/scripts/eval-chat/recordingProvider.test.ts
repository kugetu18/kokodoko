import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import { LlmProviderError } from '@/lib/llm/errors';
import { createFakeLlmProvider, jsonResult } from '@/lib/llm/fake';
import type { GenerateRequest } from '@/lib/llm/types';
import { createRecordingProvider, currentCallContext, withCallContext, type RecordedCall } from './recordingProvider';

const stage1Request = (prompt: string): GenerateRequest => ({ prompt, output: { format: 'json', schema: STAGE1_SCHEMA } });
const stage2Request = (prompt: string): GenerateRequest => ({ prompt, output: { format: 'json', schema: STAGE2_SCHEMA } });

describe('createRecordingProvider', () => {
  it('Stage・生の出力・finishReason・usage・所要時間を記録して、結果はそのまま返す', async () => {
    let clock = 0;
    const inner = createFakeLlmProvider({
      respond: (req) => {
        clock += 25;
        return jsonResult({ echo: req.prompt }, { inputTokens: 10, outputTokens: 2 });
      },
    });
    const provider = createRecordingProvider(inner, { now: () => clock });
    const calls: RecordedCall[] = [];
    const result = await withCallContext({ calls }, async () => {
      await provider.generate(stage1Request('a'));
      return provider.generate(stage2Request('b'));
    });
    expect(result.text).toBe('{"echo":"b"}');
    expect(calls.map((c) => [c.stage, c.text, c.finishReason, c.latencyMs])).toEqual([
      ['stage1', '{"echo":"a"}', 'stop', 25],
      ['stage2', '{"echo":"b"}', 'stop', 25],
    ]);
    expect(calls[0].usage).toMatchObject({ inputTokens: 10, outputTokens: 2 });
  });

  it('2 つの問題を並行して流しても記録が混ざらない（AsyncLocalStorage）', async () => {
    const inner = createFakeLlmProvider({
      respond: (req) => jsonResult({ p: req.prompt }),
    });
    const provider = createRecordingProvider(inner);
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const runQuestion = (name: string, wait: number) => {
      const calls: RecordedCall[] = [];
      return withCallContext({ calls, meta: name }, async () => {
        await delay(wait);
        await provider.generate(stage1Request(`${name}-1`));
        await delay(wait);
        expect(currentCallContext()?.meta).toBe(name);
        await provider.generate(stage2Request(`${name}-2`));
        return calls;
      });
    };
    const [a, b] = await Promise.all([runQuestion('A', 5), runQuestion('B', 1)]);
    expect(a.map((c) => c.text)).toEqual(['{"p":"A-1"}', '{"p":"A-2"}']);
    expect(b.map((c) => c.text)).toEqual(['{"p":"B-1"}', '{"p":"B-2"}']);
  });

  it('例外は分類とステータスを記録して投げ直す', async () => {
    const inner = createFakeLlmProvider({ respond: [new LlmProviderError({ kind: 'rate_limit', status: 429 })] });
    const provider = createRecordingProvider(inner);
    const calls: RecordedCall[] = [];
    await expect(withCallContext({ calls }, () => provider.generate(stage1Request('x')))).rejects.toThrow(LlmProviderError);
    expect(calls[0]).toMatchObject({ stage: 'stage1', text: null, error: { kind: 'rate_limit', status: 429 } });
  });

  it('文脈の外の呼び出しは記録しない（エラーにもしない）', async () => {
    const provider = createRecordingProvider(createFakeLlmProvider({ respond: ['plain'] }));
    await expect(provider.generate({ prompt: 'x', output: { format: 'text' } })).resolves.toMatchObject({ text: 'plain' });
  });
});
