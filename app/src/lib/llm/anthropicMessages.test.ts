import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import {
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  buildAnthropicMessagesBody,
  extractAnthropicText,
  toAnthropicFinishReason,
  toAnthropicGenerateResult,
  toAnthropicPrefixCache,
  toAnthropicTokenUsage,
  type AnthropicBodyConfig,
} from './anthropicMessages';
import { toAnthropicThinking } from './effort';
import { buildPrefixRef } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type { GenerateRequest, LlmEffort } from './types';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';

function config(overrides: Partial<AnthropicBodyConfig> = {}): AnthropicBodyConfig {
  return {
    model: HAIKU,
    thinking: toAnthropicThinking('low', HAIKU),
    defaultMaxTokens: DEFAULT_ANTHROPIC_MAX_TOKENS,
    ...overrides,
  };
}

function request(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    systemInstruction: 'SYS',
    prompt: '質問: トイレはどこ？',
    output: { format: 'json', schema: STAGE1_SCHEMA },
    ...overrides,
  };
}

const PREFIX = { key: 'area:a1:v3', text: 'スポット一覧' };
const USER_MESSAGES = [
  { role: 'user', content: [{ type: 'text', text: '質問: トイレはどこ？' }] },
];

describe('buildAnthropicMessagesBody: system 配列と cache_control の位置', () => {
  it('前置あり: systemInstruction（末尾に空行）→ 前置（cache_control 付き）の 2 ブロック', () => {
    const body = buildAnthropicMessagesBody(request({ cacheablePrefix: PREFIX }), config());
    expect(body).toStrictEqual({
      model: HAIKU,
      max_tokens: 4096,
      system: [
        { type: 'text', text: 'SYS\n\n' },
        { type: 'text', text: 'スポット一覧', cache_control: { type: 'ephemeral' } },
      ],
      messages: USER_MESSAGES,
      thinking: { type: 'adaptive' },
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: toStrictJsonSchema(STAGE1_SCHEMA) },
      },
    });
  });

  it('前置あり・systemInstruction なし: 前置（cache_control 付き）の 1 ブロックだけ', () => {
    const body = buildAnthropicMessagesBody(
      request({ systemInstruction: undefined, cacheablePrefix: PREFIX }),
      config(),
    );
    expect(body.system).toStrictEqual([
      { type: 'text', text: 'スポット一覧', cache_control: { type: 'ephemeral' } },
    ]);
    expect(body.messages).toStrictEqual(USER_MESSAGES);
  });

  it('前置あり・systemInstruction が空白のみ: 前置の 1 ブロックだけ（空のブロックを送らない）', () => {
    const body = buildAnthropicMessagesBody(
      request({ systemInstruction: ' ', cacheablePrefix: PREFIX }),
      config(),
    );
    expect(body.system).toStrictEqual([
      { type: 'text', text: 'スポット一覧', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('前置なし: systemInstruction の 1 ブロックで、cache_control はどこにも無い', () => {
    const body = buildAnthropicMessagesBody(request(), config());
    expect(body.system).toStrictEqual([{ type: 'text', text: 'SYS' }]);
    expect(body.messages).toStrictEqual(USER_MESSAGES);
    expect(JSON.stringify(body)).not.toContain('cache_control');
  });

  it('前置なし・systemInstruction なし（空文字・空白のみも同じ）: system を省き、cache_control も無い', () => {
    for (const systemInstruction of [undefined, '', '  \n']) {
      const body = buildAnthropicMessagesBody(request({ systemInstruction }), config());
      expect('system' in body).toBe(false);
      expect(JSON.stringify(body)).not.toContain('cache_control');
    }
  });

  it('cache_control は前置のブロック（system の最後）にだけ付き、messages には付かない', () => {
    const body = buildAnthropicMessagesBody(request({ cacheablePrefix: PREFIX }), config());
    const system = body.system ?? [];
    expect(system.map((b) => 'cache_control' in b)).toEqual([false, true]);
    expect(JSON.stringify(body.messages)).not.toContain('cache_control');
  });
});

describe('buildAnthropicMessagesBody: 送らないもの', () => {
  it('temperature / top_p / top_k / budget_tokens・tools・metadata を送らない（request.temperature があっても）', () => {
    for (const effort of ['none', 'low', 'medium', 'high'] as const) {
      for (const model of [HAIKU, SONNET]) {
        const body = buildAnthropicMessagesBody(
          request({ temperature: 0.1, maxOutputTokens: 2048, cacheablePrefix: PREFIX }),
          config({ model, thinking: toAnthropicThinking(effort, model) }),
        );
        const json = JSON.stringify(body);
        for (const key of [
          'temperature',
          'top_p',
          'top_k',
          'budget_tokens',
          'tools',
          'tool_choice',
          'metadata',
          'stream',
        ]) {
          expect(json).not.toContain(`"${key}"`);
        }
        expect(Object.keys(body).sort()).toEqual(
          ['max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking'].sort(),
        );
        // assistant のプレフィルを送らない（messages は user の 1 件だけ）
        expect(body.messages.map((m) => m.role)).toEqual(['user']);
      }
    }
  });
});

describe('buildAnthropicMessagesBody: effort の写像（4 値 × Haiku / Sonnet）', () => {
  const cases: ReadonlyArray<
    readonly [model: string, effort: LlmEffort, thinking: object, outputEffort: string]
  > = [
    [HAIKU, 'none', { type: 'disabled' }, 'low'],
    [HAIKU, 'low', { type: 'adaptive' }, 'low'],
    [HAIKU, 'medium', { type: 'adaptive' }, 'medium'],
    [HAIKU, 'high', { type: 'adaptive' }, 'high'],
    [SONNET, 'none', { type: 'between_tools' }, 'low'],
    [SONNET, 'low', { type: 'adaptive' }, 'low'],
    [SONNET, 'medium', { type: 'adaptive' }, 'medium'],
    [SONNET, 'high', { type: 'adaptive' }, 'high'],
  ];
  it.each(cases)('%s × %s → thinking %o・output_config.effort %s', (model, effort, thinking, out) => {
    const body = buildAnthropicMessagesBody(
      request(),
      config({ model, thinking: toAnthropicThinking(effort, model) }),
    );
    expect(body.thinking).toStrictEqual(thinking);
    expect(body.output_config.effort).toBe(out);
    expect(body.model).toBe(model);
  });

  it('thinking は呼び出しごとの複製で、本文を書き換えても次の本文に響かない', () => {
    const cfg = config();
    const first = buildAnthropicMessagesBody(request(), cfg);
    (first.thinking as { type: string }).type = 'mutated';
    const second = buildAnthropicMessagesBody(request(), cfg);
    expect(second.thinking).toStrictEqual({ type: 'adaptive' });
  });
});

describe('buildAnthropicMessagesBody: max_tokens と format', () => {
  it('max_tokens: request.maxOutputTokens が優先、無ければ config の既定（4,096）', () => {
    expect(buildAnthropicMessagesBody(request(), config()).max_tokens).toBe(4096);
    expect(buildAnthropicMessagesBody(request(), config({ defaultMaxTokens: 1000 })).max_tokens).toBe(
      1000,
    );
    expect(
      buildAnthropicMessagesBody(request({ maxOutputTokens: 8192 }), config({ defaultMaxTokens: 1000 }))
        .max_tokens,
    ).toBe(8192);
  });

  it('output が json のときだけ format が付き、toStrictJsonSchema の結果と一致する（Stage1 / Stage2）', () => {
    for (const schema of [STAGE1_SCHEMA, STAGE2_SCHEMA]) {
      const body = buildAnthropicMessagesBody(request({ output: { format: 'json', schema } }), config());
      expect(body.output_config.format).toStrictEqual({
        type: 'json_schema',
        schema: toStrictJsonSchema(schema),
      });
    }
    const text = buildAnthropicMessagesBody(request({ output: { format: 'text' } }), config());
    expect(text.output_config).toStrictEqual({ effort: 'low' });
  });

  it('strict にできないスキーマ（required の不一致）は throw する', () => {
    expect(() =>
      buildAnthropicMessagesBody(
        request({
          output: {
            format: 'json',
            schema: { type: 'object', properties: { a: { type: 'string' } }, required: [] },
          },
        }),
        config(),
      ),
    ).toThrow(/required/);
  });
});

describe('extractAnthropicText', () => {
  it('thinking ブロックから始まる content でも、text ブロックだけを順に連結する', () => {
    expect(
      extractAnthropicText([
        { type: 'thinking', text: undefined },
        { type: 'text', text: '{"spotIds":' },
        { type: 'redacted_thinking' },
        { type: 'text', text: '[],"needsKnowledge":false}' },
      ]),
    ).toBe('{"spotIds":[],"needsKnowledge":false}');
  });

  it('text ブロックが無い・content が空 / null / undefined なら空文字', () => {
    expect(extractAnthropicText([{ type: 'thinking' }])).toBe('');
    expect(extractAnthropicText([])).toBe('');
    expect(extractAnthropicText(null)).toBe('');
    expect(extractAnthropicText(undefined)).toBe('');
  });
});

describe('toAnthropicFinishReason', () => {
  it.each([
    ['end_turn', 'stop'],
    ['max_tokens', 'max_tokens'],
    ['refusal', 'safety'],
    ['stop_sequence', 'other'],
    ['tool_use', 'other'],
    ['pause_turn', 'other'],
    ['model_context_window_exceeded', 'max_tokens'],
  ] as const)('%s → %s', (stopReason, expected) => {
    expect(toAnthropicFinishReason(stopReason)).toBe(expected);
  });

  it('null / undefined → null', () => {
    expect(toAnthropicFinishReason(null)).toBeNull();
    expect(toAnthropicFinishReason(undefined)).toBeNull();
  });
});

describe('toAnthropicTokenUsage', () => {
  it('書き込みあり: input にキャッシュ読み・書きを足し戻し、推論は output に含まれる', () => {
    expect(
      toAnthropicTokenUsage({
        input_tokens: 50,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 2000,
        output_tokens: 300,
      }),
    ).toStrictEqual({
      inputTokens: 2050,
      outputTokens: 300,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 2000,
      totalTokens: 2350,
    });
  });

  it('読みあり・書きなし', () => {
    expect(
      toAnthropicTokenUsage({
        input_tokens: 40,
        cache_read_input_tokens: 2000,
        cache_creation_input_tokens: 0,
        output_tokens: 120,
      }),
    ).toStrictEqual({
      inputTokens: 2040,
      outputTokens: 120,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 2000,
      cacheWriteInputTokens: 0,
      totalTokens: 2160,
    });
  });

  it('null / undefined の項目は 0 として扱う', () => {
    expect(
      toAnthropicTokenUsage({
        input_tokens: 10,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: null,
        output_tokens: 5,
      }),
    ).toStrictEqual({
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      totalTokens: 15,
    });
    expect(toAnthropicTokenUsage({})).toStrictEqual({
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      totalTokens: 0,
    });
  });

  it('usage が null / undefined なら null', () => {
    expect(toAnthropicTokenUsage(null)).toBeNull();
    expect(toAnthropicTokenUsage(undefined)).toBeNull();
  });

  it('不変条件: 課金される非キャッシュ入力 = inputTokens − cached − cacheWrite = input_tokens', () => {
    const usage = toAnthropicTokenUsage({
      input_tokens: 77,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 500,
      output_tokens: 9,
    });
    expect(usage).not.toBeNull();
    if (!usage) return;
    expect(
      usage.inputTokens + usage.toolInputTokens - usage.cachedInputTokens - (usage.cacheWriteInputTokens ?? 0),
    ).toBe(77);
    expect(usage.outputTokens + usage.reasoningTokens).toBe(9);
  });

  it('thinking_tokens があれば推論を分離する（reasoningIncludedInOutput は付けない）', () => {
    const usage = toAnthropicTokenUsage({
      input_tokens: 50,
      cache_read_input_tokens: 2000,
      cache_creation_input_tokens: 0,
      output_tokens: 300,
      output_tokens_details: { thinking_tokens: 220 },
    });
    expect(usage).toStrictEqual({
      inputTokens: 2050,
      outputTokens: 80,
      reasoningTokens: 220,
      toolInputTokens: 0,
      cachedInputTokens: 2000,
      cacheWriteInputTokens: 0,
      totalTokens: 2350,
    });
    expect(usage && 'reasoningIncludedInOutput' in usage).toBe(false);
  });

  it('thinking_tokens が 0 でも分離の経路（reasoningTokens 0、reasoningIncludedInOutput なし）', () => {
    const usage = toAnthropicTokenUsage({
      input_tokens: 10,
      output_tokens: 40,
      output_tokens_details: { thinking_tokens: 0 },
    });
    expect(usage).toMatchObject({ outputTokens: 40, reasoningTokens: 0, totalTokens: 50 });
    expect(usage && 'reasoningIncludedInOutput' in usage).toBe(false);
  });

  it('thinking_tokens が output_tokens を超えても outputTokens は 0 で止める', () => {
    expect(
      toAnthropicTokenUsage({ input_tokens: 1, output_tokens: 5, output_tokens_details: { thinking_tokens: 7 } }),
    ).toMatchObject({ outputTokens: 0, reasoningTokens: 7 });
  });

  it.each([
    ['output_tokens_details が無い', undefined],
    ['output_tokens_details が null', null],
    ['thinking_tokens が無い', {}],
    ['thinking_tokens が null', { thinking_tokens: null }],
    ['thinking_tokens が NaN', { thinking_tokens: Number.NaN }],
    ['thinking_tokens が Infinity', { thinking_tokens: Number.POSITIVE_INFINITY }],
  ] as const)('%s なら分離せず、推論は output に含まれる', (_name, details) => {
    expect(
      toAnthropicTokenUsage({ input_tokens: 10, output_tokens: 120, output_tokens_details: details }),
    ).toStrictEqual({
      inputTokens: 10,
      outputTokens: 120,
      reasoningTokens: 0,
      reasoningIncludedInOutput: true,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      totalTokens: 130,
    });
  });

  it.each([
    ['分離の経路', { thinking_tokens: 333 }],
    ['分離の経路（thinking 0）', { thinking_tokens: 0 }],
    ['分離の経路（thinking = output）', { thinking_tokens: 500 }],
    ['分離しない経路（null）', null],
    ['分離しない経路（thinking null）', { thinking_tokens: null }],
  ] as const)('不変条件（%s）: outputTokens + reasoningTokens = output_tokens', (_name, details) => {
    const usage = toAnthropicTokenUsage({
      input_tokens: 77,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 500,
      output_tokens: 500,
      output_tokens_details: details,
    });
    expect(usage).not.toBeNull();
    if (!usage) return;
    expect(usage.outputTokens + usage.reasoningTokens).toBe(500);
    expect(usage.totalTokens).toBe(usage.inputTokens + 500);
  });
});

describe('toAnthropicPrefixCache / toAnthropicGenerateResult', () => {
  const usageOf = (read: number, write: number) =>
    toAnthropicTokenUsage({
      input_tokens: 10,
      cache_read_input_tokens: read,
      cache_creation_input_tokens: write,
      output_tokens: 5,
    });
  const ref = buildPrefixRef(PREFIX.key, 'SYS', PREFIX.text, HAIKU);

  it.each([
    ['hit', 2000, 0],
    ['hit', 2000, 100],
    ['created', 0, 2000],
    ['failed', 0, 0],
  ] as const)('%s（読み %d・書き %d）。ref は buildPrefixRef の値', (status, read, write) => {
    expect(
      toAnthropicPrefixCache(request({ cacheablePrefix: PREFIX }), HAIKU, usageOf(read, write)),
    ).toStrictEqual({ status, ref });
  });

  it('usage が取れなければ failed', () => {
    expect(toAnthropicPrefixCache(request({ cacheablePrefix: PREFIX }), HAIKU, null)).toStrictEqual({
      status: 'failed',
      ref,
    });
  });

  it('cacheablePrefix が無ければ undefined（結果に prefixCache のキーが付かない）', () => {
    expect(toAnthropicPrefixCache(request(), HAIKU, usageOf(10, 10))).toBeUndefined();
    const result = toAnthropicGenerateResult(
      { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' },
      request(),
      HAIKU,
    );
    expect(result).toStrictEqual({ text: 'x', finishReason: 'stop', usage: null });
    expect('prefixCache' in result).toBe(false);
  });

  it('応答全体の変換（text・finishReason・usage・prefixCache）', () => {
    expect(
      toAnthropicGenerateResult(
        {
          content: [
            { type: 'thinking' },
            { type: 'text', text: '{"ok":true}' },
          ],
          stop_reason: 'max_tokens',
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 2000,
            output_tokens: 5,
          },
        },
        request({ cacheablePrefix: PREFIX }),
        HAIKU,
      ),
    ).toStrictEqual({
      text: '{"ok":true}',
      finishReason: 'max_tokens',
      usage: {
        inputTokens: 2010,
        outputTokens: 5,
        reasoningTokens: 0,
        reasoningIncludedInOutput: true,
        toolInputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 2000,
        totalTokens: 2015,
      },
      prefixCache: { status: 'created', ref },
    });
  });
});

describe('境界: anthropicMessages.ts は SDK を import しない', () => {
  it('ソースに @anthropic-ai/sdk の import / require / 動的 import が無い', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./anthropicMessages.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/\bfrom\s+['"]@anthropic-ai\/sdk/);
    expect(source).not.toMatch(/\b(import|require)\s*\(\s*['"`]@anthropic-ai\/sdk/);
    expect(source).not.toMatch(/^\s*import\s+['"]@anthropic-ai\/sdk/m);
  });
});
