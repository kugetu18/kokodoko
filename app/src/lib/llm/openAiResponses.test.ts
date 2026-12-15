import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import {
  DEFAULT_OPENAI_MAX_OUTPUT_TOKENS,
  OPENAI_SCHEMA_NAME,
  buildResponsesBody,
  extractOutputText,
  hasRefusal,
  toOpenAiFinishReason,
  toOpenAiPrefixCache,
  toOpenAiResult,
  toOpenAiTokenUsage,
  type OpenAiResponseLike,
} from './openAiResponses';
import { buildPrefixRef } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type { GenerateRequest, LlmEffort, TokenUsage } from './types';

const MODEL = 'gpt-test-model';

function request(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    systemInstruction: 'SYS',
    prompt: '質問: トイレはどこ？',
    cacheablePrefix: { key: 'area:a1:v3', text: 'スポット一覧' },
    output: { format: 'json', schema: STAGE1_SCHEMA },
    temperature: 0.1,
    maxOutputTokens: 2048,
    ...overrides,
  };
}

function usage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    toolInputTokens: 0,
    cachedInputTokens: 0,
    totalTokens: 0,
    ...overrides,
  };
}

describe('buildResponsesBody: input の形とブレークポイント', () => {
  it('前置あり: developer(SYS) → developer(前置＋ブレークポイント) → user(prompt)、prompt_cache_key を送る', () => {
    const body = buildResponsesBody(request(), { model: MODEL, effort: 'none' });
    expect(body.input).toEqual([
      { role: 'developer', content: [{ type: 'input_text', text: 'SYS' }] },
      {
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: 'スポット一覧',
            prompt_cache_breakpoint: { mode: 'explicit' },
          },
        ],
      },
      { role: 'user', content: [{ type: 'input_text', text: '質問: トイレはどこ？' }] },
    ]);
    expect(body.prompt_cache_key).toBe(buildPrefixRef('area:a1:v3', 'SYS', 'スポット一覧', MODEL));
  });

  it('ブレークポイントは前置の最後のブロックにだけある（全体で 1 つ）', () => {
    const body = buildResponsesBody(request(), { model: MODEL, effort: 'low' });
    const marks = body.input.flatMap((message, m) =>
      message.content.flatMap((part, p) => ('prompt_cache_breakpoint' in part ? [[m, p]] : [])),
    );
    const prefixMessage = body.input[1];
    expect(marks).toEqual([[1, prefixMessage.content.length - 1]]);
  });

  it('前置あり・systemInstruction なし: developer(前置＋ブレークポイント) → user', () => {
    const body = buildResponsesBody(request({ systemInstruction: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    expect(body.input).toEqual([
      {
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: 'スポット一覧',
            prompt_cache_breakpoint: { mode: 'explicit' },
          },
        ],
      },
      { role: 'user', content: [{ type: 'input_text', text: '質問: トイレはどこ？' }] },
    ]);
    expect(body.prompt_cache_key).toBe(
      buildPrefixRef('area:a1:v3', undefined, 'スポット一覧', MODEL),
    );
  });

  it('前置なし: developer(SYS) → user。ブレークポイントも prompt_cache_key も無い', () => {
    const body = buildResponsesBody(request({ cacheablePrefix: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    expect(body.input).toEqual([
      { role: 'developer', content: [{ type: 'input_text', text: 'SYS' }] },
      { role: 'user', content: [{ type: 'input_text', text: '質問: トイレはどこ？' }] },
    ]);
    expect(JSON.stringify(body)).not.toContain('prompt_cache_breakpoint');
    expect('prompt_cache_key' in body).toBe(false);
  });

  it('systemInstruction が空文字・空白のみなら developer(SYS) を省く', () => {
    for (const systemInstruction of ['', '  \n']) {
      const withPrefix = buildResponsesBody(request({ systemInstruction }), {
        model: MODEL,
        effort: 'none',
      });
      expect(withPrefix.input.map((message) => message.role)).toEqual(['developer', 'user']);
      expect(withPrefix.input[0].content).toEqual([
        { type: 'input_text', text: 'スポット一覧', prompt_cache_breakpoint: { mode: 'explicit' } },
      ]);
      const withoutPrefix = buildResponsesBody(
        request({ systemInstruction, cacheablePrefix: undefined }),
        { model: MODEL, effort: 'none' },
      );
      expect(withoutPrefix.input).toEqual([
        { role: 'user', content: [{ type: 'input_text', text: '質問: トイレはどこ？' }] },
      ]);
    }
  });

  it('前置なし・systemInstruction なし: user だけ', () => {
    const body = buildResponsesBody(
      request({ cacheablePrefix: undefined, systemInstruction: undefined }),
      { model: MODEL, effort: 'none' },
    );
    expect(body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: '質問: トイレはどこ？' }] },
    ]);
    expect('prompt_cache_key' in body).toBe(false);
  });

  it('前置の内容・鍵・モデルが変われば prompt_cache_key も変わる', () => {
    const base = buildResponsesBody(request(), { model: MODEL, effort: 'none' }).prompt_cache_key;
    const otherText = buildResponsesBody(
      request({ cacheablePrefix: { key: 'area:a1:v3', text: '別の一覧' } }),
      { model: MODEL, effort: 'none' },
    ).prompt_cache_key;
    const otherModel = buildResponsesBody(request(), { model: 'gpt-other', effort: 'none' })
      .prompt_cache_key;
    expect(new Set([base, otherText, otherModel]).size).toBe(3);
  });

  it('ttlSeconds は本文に出ない', () => {
    const body = buildResponsesBody(
      request({ cacheablePrefix: { key: 'k', text: 't', ttlSeconds: 60 } }),
      { model: MODEL, effort: 'none' },
    );
    expect(JSON.stringify(body)).not.toContain('ttl');
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
  });
});

describe('buildResponsesBody: 常に送る項目', () => {
  it.each([
    ['前置あり', request()],
    ['前置なし', request({ cacheablePrefix: undefined })],
    ['text 出力', request({ output: { format: 'text' } })],
  ])('%s: store: false と prompt_cache_options.mode explicit が入る', (_label, req) => {
    const body = buildResponsesBody(req, { model: MODEL, effort: 'low' });
    expect(body.model).toBe(MODEL);
    expect(body.store).toBe(false);
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
  });

  it('instructions・metadata・tools・previous_response_id は送らない', () => {
    const body = buildResponsesBody(request(), { model: MODEL, effort: 'none' });
    for (const key of ['instructions', 'metadata', 'tools', 'previous_response_id', 'stream']) {
      expect(key in body).toBe(false);
    }
  });

  it('前置ありの本文の全体が完全一致する（キーの順序も固定）', () => {
    const body = buildResponsesBody(request(), { model: MODEL, effort: 'none' });
    expect(Object.keys(body)).toEqual([
      'model',
      'input',
      'store',
      'prompt_cache_options',
      'reasoning',
      'max_output_tokens',
      'prompt_cache_key',
      'text',
      'temperature',
    ]);
    expect(body).toEqual({
      model: MODEL,
      input: expect.any(Array),
      store: false,
      prompt_cache_options: { mode: 'explicit' },
      prompt_cache_key: buildPrefixRef('area:a1:v3', 'SYS', 'スポット一覧', MODEL),
      text: {
        format: {
          type: 'json_schema',
          name: 'output',
          strict: true,
          schema: toStrictJsonSchema(STAGE1_SCHEMA),
        },
      },
      reasoning: { effort: 'none' },
      temperature: 0.1,
      max_output_tokens: 2048,
    });
  });
});

describe('buildResponsesBody: effort の写像', () => {
  it.each<[LlmEffort, number | undefined]>([
    ['none', 0.3],
    ['low', undefined],
    ['medium', undefined],
    ['high', undefined],
  ])('%s: reasoning.effort に写し、temperature は none のときだけ送る', (effort, temperature) => {
    const body = buildResponsesBody(request({ temperature: 0.3 }), { model: MODEL, effort });
    expect(body.reasoning).toEqual({ effort });
    expect(body.temperature).toBe(temperature);
    expect('temperature' in body).toBe(temperature !== undefined);
  });

  it('none でもリクエストに temperature が無ければ送らない', () => {
    const body = buildResponsesBody(request({ temperature: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    expect('temperature' in body).toBe(false);
  });

  it('temperature 0 も none なら送る', () => {
    const body = buildResponsesBody(request({ temperature: 0 }), { model: MODEL, effort: 'none' });
    expect(body.temperature).toBe(0);
  });
});

describe('buildResponsesBody: text.format', () => {
  it.each([
    ['Stage1', STAGE1_SCHEMA],
    ['Stage2', STAGE2_SCHEMA],
  ])('%s: strict な json_schema で、schema は toStrictJsonSchema の結果と一致する', (_label, schema) => {
    const body = buildResponsesBody(request({ output: { format: 'json', schema } }), {
      model: MODEL,
      effort: 'none',
    });
    expect(body.text).toEqual({
      format: {
        type: 'json_schema',
        name: OPENAI_SCHEMA_NAME,
        strict: true,
        schema: toStrictJsonSchema(schema),
      },
    });
  });

  it('スキーマ名は固定の output で、名前の制約（英数字・_・- で 64 文字以内）を満たす', () => {
    expect(OPENAI_SCHEMA_NAME).toBe('output');
    expect(OPENAI_SCHEMA_NAME).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it("output.format === 'text' なら text を付けない", () => {
    const body = buildResponsesBody(request({ output: { format: 'text' } }), {
      model: MODEL,
      effort: 'none',
    });
    expect('text' in body).toBe(false);
  });

  it('strict にできないスキーマ（required の不一致）は throw する', () => {
    expect(() =>
      buildResponsesBody(
        request({
          output: {
            format: 'json',
            schema: { type: 'object', properties: { a: { type: 'string' } }, required: [] },
          },
        }),
        { model: MODEL, effort: 'none' },
      ),
    ).toThrow(/required/);
  });
});

describe('buildResponsesBody: max_output_tokens', () => {
  it('リクエストの maxOutputTokens が既定より優先する', () => {
    const body = buildResponsesBody(request({ maxOutputTokens: 2048 }), {
      model: MODEL,
      effort: 'none',
      defaultMaxTokens: 1000,
    });
    expect(body.max_output_tokens).toBe(2048);
  });

  it('リクエストに無ければ defaultMaxTokens', () => {
    const body = buildResponsesBody(request({ maxOutputTokens: undefined }), {
      model: MODEL,
      effort: 'none',
      defaultMaxTokens: 1000,
    });
    expect(body.max_output_tokens).toBe(1000);
  });

  it('どちらも無ければ DEFAULT_OPENAI_MAX_OUTPUT_TOKENS（4,096）', () => {
    const body = buildResponsesBody(request({ maxOutputTokens: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    expect(DEFAULT_OPENAI_MAX_OUTPUT_TOKENS).toBe(4096);
    expect(body.max_output_tokens).toBe(4096);
  });
});

describe('extractOutputText / hasRefusal', () => {
  it('message の output_text を順に連結し、reasoning の項目は飛ばす', () => {
    const response: OpenAiResponseLike = {
      output: [
        { type: 'reasoning', content: [{ type: 'reasoning_text', text: '考え中' }] },
        {
          type: 'message',
          content: [
            { type: 'output_text', text: '{"a":' },
            { type: 'output_text', text: '1' },
          ],
        },
        { type: 'message', content: [{ type: 'output_text', text: '}' }] },
      ],
    };
    expect(extractOutputText(response)).toBe('{"a":1}');
    expect(hasRefusal(response)).toBe(false);
  });

  it('refusal は text に含めず、hasRefusal が true', () => {
    const response: OpenAiResponseLike = {
      output: [
        {
          type: 'message',
          content: [
            { type: 'refusal', refusal: 'できません' },
            { type: 'output_text', text: 'X' },
          ],
        },
      ],
    };
    expect(extractOutputText(response)).toBe('X');
    expect(hasRefusal(response)).toBe(true);
  });

  it('output が無い・空なら空文字', () => {
    expect(extractOutputText({})).toBe('');
    expect(extractOutputText({ output: [] })).toBe('');
    expect(extractOutputText({ output: [{ type: 'message' }] })).toBe('');
  });

  it('reasoning の項目にある refusal 風の部品は数えない', () => {
    expect(hasRefusal({ output: [{ type: 'reasoning', content: [{ type: 'refusal' }] }] })).toBe(
      false,
    );
  });
});

describe('toOpenAiFinishReason', () => {
  const refusal = [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }];
  const text = [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }];
  it.each<[string, OpenAiResponseLike, ReturnType<typeof toOpenAiFinishReason>]>([
    ['completed', { status: 'completed', output: text }, 'stop'],
    ['completed + refusal', { status: 'completed', output: refusal }, 'safety'],
    [
      'incomplete + max_output_tokens',
      { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      'max_tokens',
    ],
    [
      'incomplete + content_filter',
      { status: 'incomplete', incomplete_details: { reason: 'content_filter' } },
      'safety',
    ],
    [
      'incomplete + refusal（理由なし）',
      { status: 'incomplete', incomplete_details: null, output: refusal },
      'safety',
    ],
    [
      'incomplete + その他の理由',
      { status: 'incomplete', incomplete_details: { reason: 'max_messages' } },
      'other',
    ],
    ['incomplete + 詳細なし', { status: 'incomplete' }, 'other'],
    ['cancelled', { status: 'cancelled' }, 'other'],
    ['in_progress', { status: 'in_progress' }, 'other'],
    ['status なし', { output: text }, null],
  ])('%s → %s', (_label, response, expected) => {
    expect(toOpenAiFinishReason(response)).toBe(expected);
  });
});

describe('toOpenAiTokenUsage', () => {
  it('reasoning を output から引き、cached・書き込み・total を写す', () => {
    expect(
      toOpenAiTokenUsage({
        input_tokens: 1000,
        input_tokens_details: { cached_tokens: 600, cache_write_tokens: 300 },
        output_tokens: 120,
        output_tokens_details: { reasoning_tokens: 20 },
        total_tokens: 1120,
      }),
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 100,
      reasoningTokens: 20,
      toolInputTokens: 0,
      cachedInputTokens: 600,
      cacheWriteInputTokens: 300,
      totalTokens: 1120,
    });
  });

  it('reasoning が output を超えても outputTokens は 0 で止める', () => {
    const result = toOpenAiTokenUsage({
      input_tokens: 10,
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 8 },
      total_tokens: 15,
    });
    expect(result?.outputTokens).toBe(0);
    expect(result?.reasoningTokens).toBe(8);
  });

  it('書き込み 0 は 0 として残す（undefined と区別する）', () => {
    const result = toOpenAiTokenUsage({
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    });
    expect(result?.cacheWriteInputTokens).toBe(0);
  });

  it('書き込みのフィールドが無ければ cacheWriteInputTokens は undefined（キー自体を付けない）', () => {
    const result = toOpenAiTokenUsage({
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 4 },
      output_tokens: 3,
      total_tokens: 13,
    });
    expect(result).not.toBeNull();
    expect(result && 'cacheWriteInputTokens' in result).toBe(false);
    expect(result?.cachedInputTokens).toBe(4);
  });

  it('欠けた項目は 0、reasoningIncludedInOutput は付けない', () => {
    const result = toOpenAiTokenUsage({});
    expect(result).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      totalTokens: 0,
    });
    expect(result && 'reasoningIncludedInOutput' in result).toBe(false);
  });

  it('details が null でも 0 として扱う', () => {
    expect(
      toOpenAiTokenUsage({
        input_tokens: 7,
        input_tokens_details: null,
        output_tokens: 2,
        output_tokens_details: null,
        total_tokens: 9,
      }),
    ).toEqual(usage({ inputTokens: 7, outputTokens: 2, totalTokens: 9 }));
  });

  it('usage が無ければ null', () => {
    expect(toOpenAiTokenUsage(undefined)).toBeNull();
    expect(toOpenAiTokenUsage(null)).toBeNull();
  });
});

describe('toOpenAiPrefixCache', () => {
  const withPrefix = buildResponsesBody(request(), { model: MODEL, effort: 'none' });
  const ref = buildPrefixRef('area:a1:v3', 'SYS', 'スポット一覧', MODEL);

  it.each<[string, TokenUsage | null, string]>([
    ['読み > 0 → hit', usage({ cachedInputTokens: 10, cacheWriteInputTokens: 5 }), 'hit'],
    ['書き > 0 → created', usage({ cacheWriteInputTokens: 5 }), 'created'],
    ['どちらも 0 → failed', usage({ cacheWriteInputTokens: 0 }), 'failed'],
    ['書き込みのフィールドなし → failed', usage(), 'failed'],
    ['usage なし → failed', null, 'failed'],
  ])('%s', (_label, u, status) => {
    expect(toOpenAiPrefixCache(withPrefix, u)).toEqual({ status, ref });
  });

  it('前置なしなら undefined', () => {
    const body = buildResponsesBody(request({ cacheablePrefix: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    expect(toOpenAiPrefixCache(body, usage({ cachedInputTokens: 10 }))).toBeUndefined();
  });
});

describe('toOpenAiResult', () => {
  it('text・finishReason・usage・prefixCache をまとめる', () => {
    const body = buildResponsesBody(request(), { model: MODEL, effort: 'none' });
    const result = toOpenAiResult(
      {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 80, cache_write_tokens: 0 },
          output_tokens: 10,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 110,
        },
      },
      body,
    );
    expect(result).toEqual({
      text: '{}',
      finishReason: 'stop',
      usage: usage({
        inputTokens: 100,
        cachedInputTokens: 80,
        cacheWriteInputTokens: 0,
        outputTokens: 10,
        totalTokens: 110,
      }),
      prefixCache: { status: 'hit', ref: body.prompt_cache_key },
    });
  });

  it('前置なしなら prefixCache を付けない', () => {
    const body = buildResponsesBody(request({ cacheablePrefix: undefined }), {
      model: MODEL,
      effort: 'none',
    });
    const result = toOpenAiResult({ status: 'completed' }, body);
    expect(result).toEqual({ text: '', finishReason: 'stop', usage: null });
    expect('prefixCache' in result).toBe(false);
  });
});

describe('SDK を import しない', () => {
  it('openAiResponses.ts のソースに openai の import / require が無い', () => {
    const source = readFileSync(new URL('./openAiResponses.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+['"]openai(\/[^'"]*)?['"]/);
    expect(source).not.toMatch(/import\(\s*['"]openai/);
    expect(source).not.toMatch(/require\(\s*['"]openai/);
  });
});
