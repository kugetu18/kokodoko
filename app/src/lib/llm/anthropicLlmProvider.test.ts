import type Anthropic from '@anthropic-ai/sdk';
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  RateLimitError,
  type ClientOptions,
} from '@anthropic-ai/sdk';
import type * as AnthropicSdk from '@anthropic-ai/sdk';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STAGE1_SCHEMA } from '@/lib/chat/parse';
import { logger } from '@/lib/logger';
import {
  DEFAULT_ANTHROPIC_MAX_RETRIES,
  DEFAULT_ANTHROPIC_TIMEOUT_MS,
  createAnthropicLlmProvider,
  createDefaultAnthropicLlmProvider,
  type AnthropicClientLike,
} from './anthropicLlmProvider';
import type { AnthropicMessageLike, AnthropicMessagesBody } from './anthropicMessages';
import { LlmProviderError } from './errors';
import { buildPrefixRef } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type { GenerateRequest, LlmEffort } from './types';

// 本物の Anthropic クラスを継承し、コンストラクタの引数とインスタンスを記録する（通信はしない）。
const sdkState = vi.hoisted(() => ({
  options: [] as unknown[],
  instances: [] as unknown[],
}));
vi.mock('@anthropic-ai/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof AnthropicSdk>();
  class RecordingAnthropic extends actual.Anthropic {
    constructor(options?: ClientOptions) {
      super(options);
      sdkState.options.push(options);
      sdkState.instances.push(this);
    }
  }
  return { ...actual, default: RecordingAnthropic, Anthropic: RecordingAnthropic };
});

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const PREFIX = { key: 'area:a1:v3', text: 'スポット一覧' };

interface FakeClient extends AnthropicClientLike {
  calls: Array<{ body: AnthropicMessagesBody; options: unknown }>;
}

function fakeClient(respond: AnthropicMessageLike | (() => Promise<AnthropicMessageLike>)): FakeClient {
  const calls: FakeClient['calls'] = [];
  return {
    calls,
    messages: {
      create: async (body, options) => {
        calls.push({ body, options });
        return typeof respond === 'function' ? respond() : respond;
      },
    },
  };
}

function failingClient(err: unknown): FakeClient {
  return fakeClient(() => Promise.reject(err));
}

const OK_MESSAGE: AnthropicMessageLike = {
  content: [{ type: 'text', text: '{"spotIds":[],"needsKnowledge":false}' }],
  stop_reason: 'end_turn',
  stop_details: null,
  usage: {
    input_tokens: 30,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 12,
  },
};

function stage1Request(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
  return {
    systemInstruction: 'SYS',
    cacheablePrefix: PREFIX,
    prompt: '質問: トイレはどこ？',
    output: { format: 'json', schema: STAGE1_SCHEMA },
    temperature: 0.1,
    maxOutputTokens: 2048,
    ...overrides,
  };
}

function headers(): Headers {
  return new Headers({ 'request-id': 'req_test' });
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockResolvedValue(undefined);
  error = vi.spyOn(logger, 'error').mockResolvedValue(undefined);
  sdkState.options.length = 0;
  sdkState.instances.length = 0;
});

describe('本物の SDK との型の互換（typecheck で検査する）', () => {
  it('Anthropic を AnthropicClientLike に、本文を MessageCreateParamsNonStreaming に、Message を AnthropicMessageLike に代入できる', () => {
    const asClient = (client: Anthropic): AnthropicClientLike => client;
    const asParams = (body: AnthropicMessagesBody): MessageCreateParamsNonStreaming => body;
    const asMessage = (message: Message): AnthropicMessageLike => message;
    expect([typeof asClient, typeof asParams, typeof asMessage]).toEqual([
      'function',
      'function',
      'function',
    ]);
  });
});

describe('createAnthropicLlmProvider: 本文（偽の client）', () => {
  it('前置あり: system 2 ブロック（最後に cache_control）、temperature を送らず、max は request の値', async () => {
    const client = fakeClient(OK_MESSAGE);
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'none' });
    await provider.generate(stage1Request());

    expect(client.calls).toHaveLength(1);
    expect(client.calls[0].body).toStrictEqual({
      model: HAIKU,
      max_tokens: 2048,
      system: [
        { type: 'text', text: 'SYS\n\n' },
        { type: 'text', text: 'スポット一覧', cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: '質問: トイレはどこ？' }] }],
      thinking: { type: 'disabled' },
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: toStrictJsonSchema(STAGE1_SCHEMA) },
      },
    });
    // リクエストごとの timeout / maxRetries は渡さない（client の設定を使う）
    expect(client.calls[0].options).toBeUndefined();
  });

  it('前置あり・systemInstruction なし: 前置の 1 ブロックだけに cache_control', async () => {
    const client = fakeClient(OK_MESSAGE);
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'low' });
    await provider.generate(stage1Request({ systemInstruction: undefined }));
    expect(client.calls[0].body.system).toStrictEqual([
      { type: 'text', text: 'スポット一覧', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('前置なし: systemInstruction の 1 ブロックで cache_control が無い。text 出力なら format も無い', async () => {
    const client = fakeClient(OK_MESSAGE);
    const provider = createAnthropicLlmProvider({ client, model: SONNET, effort: 'medium' });
    await provider.generate({
      systemInstruction: 'SYS2',
      prompt: 'Q',
      output: { format: 'text' },
      temperature: 0.3,
    });
    const body = client.calls[0].body;
    expect(body).toStrictEqual({
      model: SONNET,
      max_tokens: 4096,
      system: [{ type: 'text', text: 'SYS2' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Q' }] }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
    });
    expect(JSON.stringify(body)).not.toMatch(/cache_control|temperature|top_p|top_k|budget_tokens/);
  });

  it('max_tokens: defaultMaxTokens を指定すればそれが既定、request.maxOutputTokens が優先', async () => {
    const client = fakeClient(OK_MESSAGE);
    const provider = createAnthropicLlmProvider({
      client,
      model: HAIKU,
      effort: 'low',
      defaultMaxTokens: 1234,
    });
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    await provider.generate({ prompt: 'Q', output: { format: 'text' }, maxOutputTokens: 8192 });
    expect(client.calls.map((c) => c.body.max_tokens)).toEqual([1234, 8192]);
  });

  const effortCases: ReadonlyArray<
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
  it.each(effortCases)('effort の写像: %s × %s → thinking %o・effort %s', async (model, effort, thinking, out) => {
    const client = fakeClient(OK_MESSAGE);
    const provider = createAnthropicLlmProvider({ client, model, effort });
    await provider.generate(stage1Request());
    const body = client.calls[0].body;
    expect(body.thinking).toStrictEqual(thinking);
    expect(body.output_config.effort).toBe(out);
    expect(JSON.stringify(body)).not.toMatch(/temperature|top_p|top_k|budget_tokens/);
  });

  it('表に無いモデルで none を指定すると、生成時に throw する（low 以上は生成できる）', () => {
    const client = fakeClient(OK_MESSAGE);
    expect(() =>
      createAnthropicLlmProvider({ client, model: 'claude-opus-5-5', effort: 'none' }),
    ).toThrow(/claude-opus-5-5/);
    expect(() =>
      createAnthropicLlmProvider({ client, model: 'claude-opus-5-5', effort: 'low' }),
    ).not.toThrow();
  });
});

describe('createAnthropicLlmProvider: 応答の変換', () => {
  it('thinking ブロックから始まる content の text を連結し、usage・prefixCache（created）を返す', async () => {
    const client = fakeClient({
      content: [
        { type: 'thinking', text: undefined },
        { type: 'text', text: '{"spotIds":["s1"],' },
        { type: 'text', text: '"needsKnowledge":true}' },
      ],
      stop_reason: 'end_turn',
      stop_details: null,
      usage: {
        input_tokens: 20,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: 1500,
        output_tokens: 80,
      },
    });
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'low' });
    const result = await provider.generate(stage1Request());
    expect(result).toStrictEqual({
      text: '{"spotIds":["s1"],"needsKnowledge":true}',
      finishReason: 'stop',
      usage: {
        inputTokens: 1520,
        outputTokens: 80,
        reasoningTokens: 0,
        reasoningIncludedInOutput: true,
        toolInputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 1500,
        totalTokens: 1600,
      },
      prefixCache: { status: 'created', ref: buildPrefixRef(PREFIX.key, 'SYS', PREFIX.text, HAIKU) },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('usage.output_tokens_details.thinking_tokens があれば推論を分離して返す', async () => {
    const client = fakeClient({
      ...OK_MESSAGE,
      usage: {
        input_tokens: 20,
        cache_read_input_tokens: 1500,
        cache_creation_input_tokens: 0,
        output_tokens: 300,
        output_tokens_details: { thinking_tokens: 250 },
      },
    });
    const provider = createAnthropicLlmProvider({ client, model: SONNET, effort: 'high' });
    const result = await provider.generate(stage1Request());
    expect(result.usage).toStrictEqual({
      inputTokens: 1520,
      outputTokens: 50,
      reasoningTokens: 250,
      toolInputTokens: 0,
      cachedInputTokens: 1500,
      cacheWriteInputTokens: 0,
      totalTokens: 1820,
    });
    expect(result.prefixCache?.status).toBe('hit');
  });

  it.each([
    ['hit', 1500, 0],
    ['created', 0, 1500],
    ['failed', 0, 0],
  ] as const)('prefixCache の状態: %s', async (status, read, write) => {
    const client = fakeClient({
      ...OK_MESSAGE,
      usage: {
        input_tokens: 20,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: write,
        output_tokens: 5,
      },
    });
    const provider = createAnthropicLlmProvider({ client, model: SONNET, effort: 'high' });
    const result = await provider.generate(stage1Request());
    expect(result.prefixCache).toStrictEqual({
      status,
      ref: buildPrefixRef(PREFIX.key, 'SYS', PREFIX.text, SONNET),
    });
  });

  it('usage が無ければ usage は null、prefixCache は failed。前置なしなら prefixCache のキー自体が無い', async () => {
    const client = fakeClient({ content: [{ type: 'text', text: 'x' }], stop_reason: null });
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'low' });
    const withPrefix = await provider.generate(stage1Request());
    expect(withPrefix.usage).toBeNull();
    expect(withPrefix.finishReason).toBeNull();
    expect(withPrefix.prefixCache?.status).toBe('failed');

    const withoutPrefix = await provider.generate(stage1Request({ cacheablePrefix: undefined }));
    expect('prefixCache' in withoutPrefix).toBe(false);
  });

  it.each([
    ['end_turn', 'stop'],
    ['max_tokens', 'max_tokens'],
    ['stop_sequence', 'other'],
    ['pause_turn', 'other'],
  ] as const)('stop_reason %s → %s（refusal 以外はログを出さない）', async (stopReason, expected) => {
    const client = fakeClient({ ...OK_MESSAGE, stop_reason: stopReason });
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'low' });
    const result = await provider.generate(stage1Request());
    expect(result.finishReason).toBe(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refusal: finishReason は safety で、warn ログ llm.anthropic_refusal に category と model を残す', async () => {
    const client = fakeClient({
      content: [],
      stop_reason: 'refusal',
      stop_details: { category: 'general_harms' },
      usage: { input_tokens: 10, output_tokens: 0 },
    });
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'none' });
    const result = await provider.generate(stage1Request());
    expect(result.finishReason).toBe('safety');
    expect(result.text).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({
      event: 'llm.anthropic_refusal',
      model: HAIKU,
      category: 'general_harms',
    });
  });

  it('refusal で stop_details が null でも category: null でログを残す', async () => {
    const client = fakeClient({ content: [], stop_reason: 'refusal', stop_details: null });
    const provider = createAnthropicLlmProvider({ client, model: HAIKU, effort: 'low' });
    await provider.generate(stage1Request());
    expect(warn).toHaveBeenCalledWith({ event: 'llm.anthropic_refusal', model: HAIKU, category: null });
  });
});

describe('createAnthropicLlmProvider: 例外の分類', () => {
  const SDK_SECRET_TEXT = 'sdk-internal-detail-should-not-leak';

  /** 例外を投げる client で generate し、包み直しとログを検査して、捕まえた例外を返す。 */
  async function wrappedErrorOf(
    err: unknown,
    expected: {
      kind: string;
      status: number | undefined;
      event: string;
      severity: 'warn' | 'error';
      errorType: string | null;
    },
  ): Promise<unknown> {
    const provider = createAnthropicLlmProvider({
      client: failingClient(err),
      model: HAIKU,
      effort: 'low',
    });
    const caught = await provider.generate(stage1Request()).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(caught).toBeInstanceOf(LlmProviderError);
    if (!(caught instanceof LlmProviderError)) return caught;
    expect(caught.kind).toBe(expected.kind);
    expect(caught.status).toBe(expected.status);
    expect(caught.cause).toBe(err);
    // 中立の文言（SDK の文言を含まない）
    expect(caught.message).toBe(
      expected.status !== undefined
        ? `生成サービスの呼び出しに失敗しました（HTTP ${expected.status}）`
        : '生成サービスの呼び出しに失敗しました',
    );
    expect(caught.message).not.toContain(SDK_SECRET_TEXT);

    const spy = expected.severity === 'warn' ? warn : error;
    const other = expected.severity === 'warn' ? error : warn;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expected.event,
        model: HAIKU,
        kind: expected.kind,
        status: expected.status ?? null,
        errorType: expected.errorType,
      }),
    );
    return caught;
  }

  function body(type: string): object {
    return { type: 'error', error: { type, message: SDK_SECRET_TEXT } };
  }

  type Expected = Parameters<typeof wrappedErrorOf>[1];
  const cases: ReadonlyArray<
    readonly [name: string, makeError: () => unknown, expected: Expected]
  > = [
    [
      '429 RateLimitError → rate_limit（warn llm.anthropic_rate_limited）',
      () =>
        new RateLimitError(429, body('rate_limit_error'), undefined, headers(), 'rate_limit_error'),
      { kind: 'rate_limit', status: 429, event: 'llm.anthropic_rate_limited', severity: 'warn', errorType: 'rate_limit_error' },
    ],
    [
      '529 overloaded_error（SDK では InternalServerError）→ overloaded（warn llm.anthropic_overloaded）',
      () =>
        new InternalServerError(529, body('overloaded_error'), undefined, headers(), 'overloaded_error'),
      { kind: 'overloaded', status: 529, event: 'llm.anthropic_overloaded', severity: 'warn', errorType: 'overloaded_error' },
    ],
    [
      'APIError.generate の 529 も overloaded',
      () =>
        APIError.generate(529, body('overloaded_error'), undefined, headers()),
      { kind: 'overloaded', status: 529, event: 'llm.anthropic_overloaded', severity: 'warn', errorType: 'overloaded_error' },
    ],
    [
      '400 BadRequestError → bad_request（error llm.anthropic_invalid_request）',
      () =>
        new BadRequestError(400, body('invalid_request_error'), undefined, headers(), 'invalid_request_error'),
      { kind: 'bad_request', status: 400, event: 'llm.anthropic_invalid_request', severity: 'error', errorType: 'invalid_request_error' },
    ],
    [
      '402 billing_error（残高切れ）→ quota（error llm.anthropic_credit_exhausted）',
      () =>
        APIError.generate(402, body('billing_error'), undefined, headers()),
      { kind: 'quota', status: 402, event: 'llm.anthropic_credit_exhausted', severity: 'error', errorType: 'billing_error' },
    ],
    [
      'APIConnectionTimeoutError → timeout（warn llm.anthropic_timeout、status なし）',
      () =>
        new APIConnectionTimeoutError({ message: SDK_SECRET_TEXT }),
      { kind: 'timeout', status: undefined, event: 'llm.anthropic_timeout', severity: 'warn', errorType: null },
    ],
    [
      '不明（401 AuthenticationError）→ unknown。status と error type をログに残す',
      () =>
        new AuthenticationError(401, body('authentication_error'), undefined, headers(), 'authentication_error'),
      { kind: 'unknown', status: 401, event: 'llm.anthropic_failed', severity: 'error', errorType: 'authentication_error' },
    ],
    [
      '不明（500 api_error）→ unknown',
      () =>
        APIError.generate(500, body('api_error'), undefined, headers()),
      { kind: 'unknown', status: 500, event: 'llm.anthropic_failed', severity: 'error', errorType: 'api_error' },
    ],
    [
      '不明（接続エラー）→ unknown、status なし',
      () =>
        new APIConnectionError({ message: SDK_SECRET_TEXT }),
      { kind: 'unknown', status: undefined, event: 'llm.anthropic_failed', severity: 'error', errorType: null },
    ],
    [
      '不明（SDK 以外の例外）→ unknown、status なし',
      () =>
        new Error(SDK_SECRET_TEXT),
      { kind: 'unknown', status: undefined, event: 'llm.anthropic_failed', severity: 'error', errorType: null },
    ],
  ];

  it.each(cases)('%s', async (_name, makeError, expected) => {
    await expect(wrappedErrorOf(makeError(), expected)).resolves.toBeInstanceOf(LlmProviderError);
  });

  it('API の例外では request-id もログに残す', async () => {
    const [, makeError, expected] = cases[0];
    await wrappedErrorOf(makeError(), expected);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req_test' }));
  });
});

describe('createDefaultAnthropicLlmProvider', () => {
  it('timeout（ミリ秒）と maxRetries の既定（30,000・1）を SDK に渡し、env の暗黙の読み込みに頼らない', () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://env-base-url.invalid');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'env-auth-token');
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-api-key');

    createDefaultAnthropicLlmProvider({ apiKey: 'sk-test', model: HAIKU, effort: 'none' });

    expect(DEFAULT_ANTHROPIC_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_ANTHROPIC_MAX_RETRIES).toBe(1);
    expect(sdkState.options).toStrictEqual([
      {
        apiKey: 'sk-test',
        authToken: null,
        baseURL: null,
        webhookKey: null,
        timeout: 30_000,
        maxRetries: 1,
      },
    ]);
    const client = sdkState.instances[0] as Anthropic;
    expect(client.timeout).toBe(30_000);
    expect(client.maxRetries).toBe(1);
    expect(client.apiKey).toBe('sk-test');
    expect(client.authToken).toBeNull();
    expect(client.baseURL).toBe('https://api.anthropic.com');
  });

  it('baseUrl・timeoutMs・maxRetries を指定するとそのまま渡す', () => {
    createDefaultAnthropicLlmProvider({
      apiKey: 'sk-test',
      baseUrl: 'https://proxy.example.test',
      model: SONNET,
      effort: 'high',
      timeoutMs: 5_000,
      maxRetries: 0,
    });
    const client = sdkState.instances[0] as Anthropic;
    expect(client.baseURL).toBe('https://proxy.example.test');
    expect(client.timeout).toBe(5_000);
    expect(client.maxRetries).toBe(0);
  });

  it('API キーが空なら throw し、SDK のクライアントを作らない', () => {
    expect(() =>
      createDefaultAnthropicLlmProvider({ apiKey: ' ', model: HAIKU, effort: 'low' }),
    ).toThrow(/API キー/);
    expect(sdkState.instances).toEqual([]);
  });

  it('表に無いモデルで none なら throw する', () => {
    expect(() =>
      createDefaultAnthropicLlmProvider({ apiKey: 'sk-test', model: 'claude-opus-5-5', effort: 'none' }),
    ).toThrow(/claude-opus-5-5/);
  });
});
