import OpenAI, {
  APIConnectionTimeoutError,
  APIError,
  BadRequestError,
  InternalServerError,
  RateLimitError,
} from 'openai';
import type {
  Response as OpenAiSdkResponse,
  ResponseCreateParamsNonStreaming,
} from 'openai/resources/responses/responses';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STAGE1_SCHEMA } from '@/lib/chat/parse';
import { logger } from '@/lib/logger';
import { LlmProviderError } from './errors';
import {
  DEFAULT_OPENAI_MAX_RETRIES,
  DEFAULT_OPENAI_TIMEOUT_MS,
  buildOpenAiClientOptions,
  createDefaultOpenAiLlmProvider,
  createOpenAiLlmProvider,
  type OpenAiClientLike,
} from './openAiLlmProvider';
import {
  buildResponsesBody,
  type OpenAiResponseLike,
  type OpenAiResponsesBody,
} from './openAiResponses';
import { buildPrefixRef } from './prefixCache';
import { toStrictJsonSchema } from './strictJsonSchema';
import type { GenerateRequest } from './types';

const MODEL = 'gpt-test-model';
const NEUTRAL_MESSAGE = /^生成サービスの呼び出しに失敗しました/;

interface FakeClient extends OpenAiClientLike {
  calls: OpenAiResponsesBody[];
}

function fakeClient(respond: (body: OpenAiResponsesBody) => OpenAiResponseLike | Error): FakeClient {
  const calls: OpenAiResponsesBody[] = [];
  return {
    calls,
    responses: {
      create: async (body) => {
        calls.push(body);
        const out = respond(body);
        if (out instanceof Error) throw out;
        return out;
      },
    },
  };
}

function completed(text: string, extra: Partial<OpenAiResponseLike> = {}): OpenAiResponseLike {
  return {
    id: 'resp_1',
    status: 'completed',
    output: [
      { type: 'reasoning', content: [] },
      { type: 'message', content: [{ type: 'output_text', text }] },
    ],
    ...extra,
  };
}

function cachedRequest(overrides: Partial<GenerateRequest> = {}): GenerateRequest {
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

function headers(extra: Record<string, string> = {}): Headers {
  return new Headers({ 'x-request-id': 'req_123', ...extra });
}

function apiError(status: number, error: Record<string, unknown>): APIError {
  return APIError.generate(status, { error }, undefined, headers());
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockResolvedValue(undefined);
  error = vi.spyOn(logger, 'error').mockResolvedValue(undefined);
});

describe('本物の OpenAI SDK との型の互換（typecheck で検査する）', () => {
  it('OpenAI を OpenAiClientLike に、本文を ResponseCreateParamsNonStreaming に、Response を OpenAiResponseLike に代入できる', () => {
    const asClient = (client: OpenAI): OpenAiClientLike => client;
    const asParams = (body: OpenAiResponsesBody): ResponseCreateParamsNonStreaming => body;
    const asResponse = (response: OpenAiSdkResponse): OpenAiResponseLike => response;
    expect([typeof asClient, typeof asParams, typeof asResponse]).toEqual([
      'function',
      'function',
      'function',
    ]);
  });
});

describe('createOpenAiLlmProvider: 本文', () => {
  it('前置あり: buildResponsesBody の本文をそのまま 1 回送る', async () => {
    const client = fakeClient(() => completed('{}'));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    await provider.generate(cachedRequest());
    expect(client.calls).toEqual([
      {
        model: MODEL,
        input: [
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
        ],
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
      },
    ]);
  });

  it('前置なし: ブレークポイントと prompt_cache_key が無く、store と mode explicit は入る', async () => {
    const client = fakeClient(() => completed('{}'));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'low' });
    const result = await provider.generate(cachedRequest({ cacheablePrefix: undefined }));
    const [body] = client.calls;
    expect(JSON.stringify(body)).not.toContain('prompt_cache_breakpoint');
    expect('prompt_cache_key' in body).toBe(false);
    expect(body.store).toBe(false);
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect('temperature' in body).toBe(false);
    expect('prefixCache' in result).toBe(false);
  });

  it('effort high: temperature を送らない', async () => {
    const client = fakeClient(() => completed('{}'));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'high' });
    await provider.generate(cachedRequest({ temperature: 0.3 }));
    expect(client.calls[0].reasoning).toEqual({ effort: 'high' });
    expect('temperature' in client.calls[0]).toBe(false);
  });

  it('max_output_tokens: リクエスト > defaultMaxTokens > 4,096', async () => {
    const client = fakeClient(() => completed('{}'));
    const withDefault = createOpenAiLlmProvider({
      client,
      model: MODEL,
      effort: 'none',
      defaultMaxTokens: 1500,
    });
    const withoutDefault = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    await withDefault.generate(cachedRequest({ maxOutputTokens: 2048 }));
    await withDefault.generate(cachedRequest({ maxOutputTokens: undefined }));
    await withoutDefault.generate(cachedRequest({ maxOutputTokens: undefined }));
    expect(client.calls.map((b) => b.max_output_tokens)).toEqual([2048, 1500, 4096]);
  });
});

describe('createOpenAiLlmProvider: 結果', () => {
  it('text・finishReason・usage・prefixCache（created）を返す', async () => {
    const client = fakeClient(() =>
      completed('{"spotIds":[],"needsKnowledge":false}', {
        usage: {
          input_tokens: 2000,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 1800 },
          output_tokens: 50,
          output_tokens_details: { reasoning_tokens: 30 },
          total_tokens: 2050,
        },
      }),
    );
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'low' });
    const result = await provider.generate(cachedRequest());
    expect(result).toEqual({
      text: '{"spotIds":[],"needsKnowledge":false}',
      finishReason: 'stop',
      usage: {
        inputTokens: 2000,
        outputTokens: 20,
        reasoningTokens: 30,
        toolInputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 1800,
        totalTokens: 2050,
      },
      prefixCache: {
        status: 'created',
        ref: buildPrefixRef('area:a1:v3', 'SYS', 'スポット一覧', MODEL),
      },
    });
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('hit: キャッシュ読みがあれば hit', async () => {
    const client = fakeClient(() =>
      completed('{}', {
        usage: {
          input_tokens: 2000,
          input_tokens_details: { cached_tokens: 1800, cache_write_tokens: 0 },
          output_tokens: 5,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2005,
        },
      }),
    );
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest());
    expect(result.prefixCache?.status).toBe('hit');
  });

  it('failed（usage なし）: 前置ありで usage が無ければ prefixCache は failed', async () => {
    const client = fakeClient(() => completed('{}'));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest());
    expect(result.usage).toBeNull();
    expect(result.prefixCache?.status).toBe('failed');
  });

  it('incomplete + max_output_tokens → max_tokens（ログは出さない。route が warn を出す）', async () => {
    const client = fakeClient(() => ({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"spot' }] }],
    }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest());
    expect(result.finishReason).toBe('max_tokens');
    expect(result.text).toBe('{"spot');
    expect(warn).not.toHaveBeenCalled();
  });

  it('refusal → safety。text は output_text の部分だけで、warn ログ llm.openai_refusal を残す', async () => {
    const client = fakeClient(() => ({
      id: 'resp_r',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'お答えできません' }] }],
    }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest());
    expect(result.finishReason).toBe('safety');
    expect(result.text).toBe('');
    expect(warn).toHaveBeenCalledWith({
      event: 'llm.openai_refusal',
      model: MODEL,
      responseId: 'resp_r',
      status: 'completed',
      reason: 'refusal',
    });
  });

  it('incomplete + content_filter → safety（理由をログに残す）', async () => {
    const client = fakeClient(() => ({
      status: 'incomplete',
      incomplete_details: { reason: 'content_filter' },
    }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest());
    expect(result.finishReason).toBe('safety');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'llm.openai_refusal', reason: 'content_filter' }),
    );
  });

  it('status が無ければ finishReason は null', async () => {
    const client = fakeClient(() => ({ output: [] }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const result = await provider.generate(cachedRequest({ cacheablePrefix: undefined }));
    expect(result).toEqual({ text: '', finishReason: null, usage: null });
  });
});

describe('createOpenAiLlmProvider: status failed', () => {
  it('error ログを残し、中立の文言の LlmProviderError を throw する', async () => {
    const client = fakeClient(() => ({
      id: 'resp_f',
      status: 'failed',
      error: { code: 'server_error', message: 'internal detail of org_abc' },
    }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const promise = provider.generate(cachedRequest());
    await expect(promise).rejects.toBeInstanceOf(LlmProviderError);
    await expect(promise).rejects.toMatchObject({ kind: 'unknown', status: undefined });
    await expect(promise).rejects.toThrow(NEUTRAL_MESSAGE);
    await expect(promise).rejects.not.toThrow(/org_abc/);
    expect(error).toHaveBeenCalledWith({
      event: 'llm.openai_response_failed',
      model: MODEL,
      responseId: 'resp_f',
      code: 'server_error',
      error: 'internal detail of org_abc',
    });
  });

  it('code が rate_limit_exceeded なら kind は rate_limit', async () => {
    const client = fakeClient(() => ({ status: 'failed', error: { code: 'rate_limit_exceeded' } }));
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    await expect(provider.generate(cachedRequest())).rejects.toMatchObject({
      name: 'LlmProviderError',
      kind: 'rate_limit',
    });
  });
});

describe('createOpenAiLlmProvider: 例外の分類', () => {
  async function run(err: Error): Promise<LlmProviderError> {
    const client = fakeClient(() => err);
    const provider = createOpenAiLlmProvider({ client, model: MODEL, effort: 'none' });
    const caught = await provider.generate(cachedRequest()).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(LlmProviderError);
    const wrapped = caught as LlmProviderError;
    expect(wrapped.message).toMatch(NEUTRAL_MESSAGE);
    expect(wrapped.message).not.toContain('sk-');
    expect(wrapped.message).not.toContain('billing');
    expect(wrapped.cause).toBe(err);
    return wrapped;
  }

  it('429 insufficient_quota → quota（ERROR ログ llm.openai_quota_exhausted）', async () => {
    const err = apiError(429, {
      code: 'insufficient_quota',
      type: 'insufficient_quota',
      message: 'You exceeded your current quota, please check your plan and billing details.',
    });
    expect(err).toBeInstanceOf(RateLimitError);
    const wrapped = await run(err);
    expect(wrapped).toMatchObject({ kind: 'quota', status: 429 });
    expect(wrapped.message).toBe('生成サービスの呼び出しに失敗しました（HTTP 429）');
    expect(error).toHaveBeenCalledWith({
      event: 'llm.openai_quota_exhausted',
      model: MODEL,
      status: 429,
      code: 'insufficient_quota',
      type: 'insufficient_quota',
      requestId: 'req_123',
      error: err.message,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('429 のレート超過 → rate_limit（WARNING ログ llm.openai_rate_limited）', async () => {
    const err = apiError(429, {
      code: 'rate_limit_exceeded',
      type: 'requests',
      message: 'Rate limit reached for gpt in organization org-xxx on tokens per min',
    });
    const wrapped = await run(err);
    expect(wrapped).toMatchObject({ kind: 'rate_limit', status: 429 });
    expect(wrapped.message).not.toContain('org-xxx');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'llm.openai_rate_limited',
        code: 'rate_limit_exceeded',
        requestId: 'req_123',
      }),
    );
    expect(error).not.toHaveBeenCalled();
  });

  it('400 → bad_request（ERROR ログ llm.openai_bad_request）', async () => {
    const err = apiError(400, {
      code: 'unsupported_parameter',
      type: 'invalid_request_error',
      message: "Unsupported parameter: 'temperature'",
    });
    expect(err).toBeInstanceOf(BadRequestError);
    const wrapped = await run(err);
    expect(wrapped).toMatchObject({ kind: 'bad_request', status: 400 });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'llm.openai_bad_request', status: 400 }),
    );
  });

  it('timeout → timeout（WARNING ログ llm.openai_timeout、HTTP の番号なし）', async () => {
    const wrapped = await run(new APIConnectionTimeoutError());
    expect(wrapped).toMatchObject({ kind: 'timeout', status: undefined });
    expect(wrapped.message).toBe('生成サービスの呼び出しに失敗しました');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'llm.openai_timeout', model: MODEL }),
    );
  });

  it('500 → unknown（ERROR ログ llm.openai_request_failed、status を残す）', async () => {
    const err = apiError(500, { message: 'server exploded' });
    expect(err).toBeInstanceOf(InternalServerError);
    const wrapped = await run(err);
    expect(wrapped).toMatchObject({ kind: 'unknown', status: 500 });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'llm.openai_request_failed', status: 500 }),
    );
  });

  it('SDK 以外の例外 → unknown（status なし）', async () => {
    const wrapped = await run(new TypeError('boom sk-secret'));
    expect(wrapped).toMatchObject({ kind: 'unknown', status: undefined });
    expect(error).toHaveBeenCalledWith({
      event: 'llm.openai_request_failed',
      model: MODEL,
      error: 'boom sk-secret',
    });
  });
});

describe('buildOpenAiClientOptions', () => {
  it('既定: timeout 20,000 ms・maxRetries 1。env 由来の項目はすべて null で明示する', () => {
    expect(DEFAULT_OPENAI_TIMEOUT_MS).toBe(20_000);
    expect(DEFAULT_OPENAI_MAX_RETRIES).toBe(1);
    expect(buildOpenAiClientOptions({ apiKey: 'sk-test', model: MODEL, effort: 'none' })).toEqual({
      apiKey: 'sk-test',
      baseURL: null,
      organization: null,
      project: null,
      adminAPIKey: null,
      webhookSecret: null,
      logLevel: 'warn',
      timeout: 20_000,
      maxRetries: 1,
    });
  });

  it('baseUrl・timeoutMs・maxRetries を渡す', () => {
    expect(
      buildOpenAiClientOptions({
        apiKey: 'sk-test',
        baseUrl: 'http://proxy.test/v1',
        model: MODEL,
        effort: 'low',
        timeoutMs: 5000,
        maxRetries: 0,
      }),
    ).toMatchObject({ baseURL: 'http://proxy.test/v1', timeout: 5000, maxRetries: 0 });
  });

  it('本物の OpenAI に渡すと、環境変数（OPENAI_*）が効かない', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env');
    vi.stubEnv('OPENAI_BASE_URL', 'http://env.invalid/v1');
    vi.stubEnv('OPENAI_ORG_ID', 'org-env');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-env');
    vi.stubEnv('OPENAI_ADMIN_KEY', 'admin-env');
    vi.stubEnv('OPENAI_WEBHOOK_SECRET', 'whsec-env');
    const client = new OpenAI(
      buildOpenAiClientOptions({ apiKey: 'sk-test', model: MODEL, effort: 'none' }),
    );
    expect(client.apiKey).toBe('sk-test');
    expect(client.baseURL).toBe('https://api.openai.com/v1');
    expect(client.organization).toBeNull();
    expect(client.project).toBeNull();
    expect(client.adminAPIKey).toBeNull();
    expect(client.webhookSecret).toBeNull();
    expect(client.timeout).toBe(20_000);
    expect(client.maxRetries).toBe(1);
  });
});

describe('createDefaultOpenAiLlmProvider（fetch を差し替えて通信しない）', () => {
  interface FetchCall {
    url: string;
    headers: Headers;
    body: unknown;
  }

  function stubFetch(
    respond: (call: FetchCall, index: number, signal: AbortSignal | null | undefined) => Promise<Response>,
  ): FetchCall[] {
    const calls: FetchCall[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const call: FetchCall = {
        url: String(input),
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      };
      calls.push(call);
      return respond(call, calls.length - 1, init?.signal);
    });
    return calls;
  }

  function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-request-id': 'req_http', ...extra },
    });
  }

  it('baseUrl/responses に本文を送り、env の鍵・組織・プロジェクトを使わない', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env');
    vi.stubEnv('OPENAI_BASE_URL', 'http://env.invalid/v1');
    vi.stubEnv('OPENAI_ORG_ID', 'org-env');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-env');
    const calls = stubFetch(async () =>
      jsonResponse(200, {
        id: 'resp_http',
        object: 'response',
        status: 'completed',
        output: [
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: '{"ok":true}', annotations: [] }],
          },
        ],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 8 },
          output_tokens: 3,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 13,
        },
      }),
    );
    const provider = createDefaultOpenAiLlmProvider({
      apiKey: 'sk-test',
      baseUrl: 'http://openai.test/v1',
      model: MODEL,
      effort: 'medium',
    });
    const request = cachedRequest();
    const result = await provider.generate(request);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://openai.test/v1/responses');
    expect(calls[0].headers.get('authorization')).toBe('Bearer sk-test');
    expect(calls[0].headers.get('openai-organization')).toBeNull();
    expect(calls[0].headers.get('openai-project')).toBeNull();
    expect(calls[0].body).toEqual(buildResponsesBody(request, { model: MODEL, effort: 'medium' }));
    expect(result).toMatchObject({
      text: '{"ok":true}',
      finishReason: 'stop',
      prefixCache: { status: 'created' },
    });
  });

  it('baseUrl を省くと SDK の既定の URL（OPENAI_BASE_URL は読まない）', async () => {
    vi.stubEnv('OPENAI_BASE_URL', 'http://env.invalid/v1');
    const calls = stubFetch(async () => jsonResponse(200, { status: 'completed', output: [] }));
    const provider = createDefaultOpenAiLlmProvider({ apiKey: 'sk-test', model: MODEL, effort: 'none' });
    await provider.generate(cachedRequest());
    expect(calls[0].url).toBe('https://api.openai.com/v1/responses');
  });

  it('maxRetries の既定は 1（500 で 1 回だけ再試行し、unknown で throw）', async () => {
    const calls = stubFetch(async () =>
      jsonResponse(500, { error: { message: 'oops' } }, { 'retry-after-ms': '1' }),
    );
    const provider = createDefaultOpenAiLlmProvider({ apiKey: 'sk-test', model: MODEL, effort: 'none' });
    await expect(provider.generate(cachedRequest())).rejects.toMatchObject({
      name: 'LlmProviderError',
      kind: 'unknown',
      status: 500,
    });
    expect(calls).toHaveLength(2);
  });

  it('maxRetries: 0 なら再試行しない。HTTP 429 の insufficient_quota は quota に分類する', async () => {
    const calls = stubFetch(async () =>
      jsonResponse(429, {
        error: { code: 'insufficient_quota', type: 'insufficient_quota', message: 'billing' },
      }),
    );
    const provider = createDefaultOpenAiLlmProvider({
      apiKey: 'sk-test',
      model: MODEL,
      effort: 'none',
      maxRetries: 0,
    });
    await expect(provider.generate(cachedRequest())).rejects.toMatchObject({
      kind: 'quota',
      status: 429,
      message: '生成サービスの呼び出しに失敗しました（HTTP 429）',
    });
    expect(calls).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'llm.openai_quota_exhausted', requestId: 'req_http' }),
    );
  });

  it('HTTP 429 のレート超過は rate_limit', async () => {
    stubFetch(async () =>
      jsonResponse(
        429,
        { error: { code: 'rate_limit_exceeded', type: 'tokens', message: 'slow down' } },
        { 'x-should-retry': 'false' },
      ),
    );
    const provider = createDefaultOpenAiLlmProvider({ apiKey: 'sk-test', model: MODEL, effort: 'none' });
    await expect(provider.generate(cachedRequest())).rejects.toMatchObject({ kind: 'rate_limit' });
  });

  it('timeoutMs を過ぎると timeout に分類する', async () => {
    stubFetch(
      (_call, _index, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    const provider = createDefaultOpenAiLlmProvider({
      apiKey: 'sk-test',
      model: MODEL,
      effort: 'none',
      timeoutMs: 20,
      maxRetries: 0,
    });
    await expect(provider.generate(cachedRequest())).rejects.toMatchObject({
      name: 'LlmProviderError',
      kind: 'timeout',
    });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'llm.openai_timeout' }));
  });
});
