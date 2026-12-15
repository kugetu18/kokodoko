import { createHash } from 'node:crypto';
import {
  ThinkingLevel,
  Type,
  type CreateCachedContentParameters,
  type GenerateContentParameters,
  type GoogleGenAI,
} from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { LlmProviderError } from './errors';
import {
  CACHE_CREATE_ABORT_MS,
  CACHE_CREATE_WAIT_MS,
  CACHE_FAILURE_MAX_ENTRIES,
  CACHE_FAILURE_SHORT_MS,
  buildPrefixCacheKey,
  createDefaultGeminiLlmProvider,
  createGeminiLlmProvider,
  toGenAiSchema,
  toGenAiThinkingConfig,
  type GenAiClientLike,
  type GenAiResponseLike,
  type PrefixCacheEntry,
  type PrefixCacheFailure,
} from './geminiLlmProvider';
import type { GenerateRequest, GenerateTiming, JsonSchema } from './types';

const MODEL = 'gemini-test-model';

const STAGE1_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    spotIds: { type: 'array', items: { type: 'string' } },
    needsKnowledge: { type: 'boolean' },
  },
  required: ['spotIds', 'needsKnowledge'],
};

const STAGE1_GENAI_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    spotIds: { type: Type.ARRAY, items: { type: Type.STRING } },
    needsKnowledge: { type: Type.BOOLEAN },
  },
  required: ['spotIds', 'needsKnowledge'],
};

interface FakeClient extends GenAiClientLike {
  generateCalls: GenerateContentParameters[];
  createCalls: CreateCachedContentParameters[];
}

function fakeClient(opts: {
  response?: GenAiResponseLike;
  create?: (params: CreateCachedContentParameters, index: number) => Promise<{ name?: string }>;
} = {}): FakeClient {
  const generateCalls: GenerateContentParameters[] = [];
  const createCalls: CreateCachedContentParameters[] = [];
  return {
    generateCalls,
    createCalls,
    models: {
      generateContent: async (params) => {
        generateCalls.push(params);
        return opts.response ?? { text: '{"ok":true}', candidates: [{ finishReason: 'STOP' }] };
      },
    },
    caches: {
      create: async (params) => {
        createCalls.push(params);
        const index = createCalls.length - 1;
        return opts.create ? opts.create(params, index) : { name: `cachedContents/c${index}` };
      },
    },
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

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockResolvedValue(undefined);
});

describe('本物の GoogleGenAI との型の互換', () => {
  it('GoogleGenAI を GenAiClientLike に代入できる（typecheck で検査する）', () => {
    const asClient = (ai: GoogleGenAI): GenAiClientLike => ai;
    expect(typeof asClient).toBe('function');
  });
});

describe('createGeminiLlmProvider: cacheablePrefix なし', () => {
  it('systemInstruction と prompt をそのまま送り、config が完全一致する', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    const result = await provider.generate({
      systemInstruction: 'SYS',
      prompt: 'Q',
      output: { format: 'json', schema: STAGE1_SCHEMA },
      temperature: 0.3,
      maxOutputTokens: 8192,
    });
    expect(client.generateCalls).toEqual([
      {
        model: MODEL,
        contents: [{ role: 'user', parts: [{ text: 'Q' }] }],
        config: {
          systemInstruction: 'SYS',
          responseMimeType: 'application/json',
          responseSchema: STAGE1_GENAI_SCHEMA,
          temperature: 0.3,
          maxOutputTokens: 8192,
        },
      },
    ]);
    expect(client.createCalls).toEqual([]);
    expect(result).toEqual({
      text: '{"ok":true}',
      finishReason: 'stop',
      usage: null,
    });
    expect('prefixCache' in result).toBe(false);
  });

  it("output.format === 'text' なら responseMimeType / responseSchema を付けず、未指定の項目も付けない", async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    expect(client.generateCalls[0].config).toEqual({});
    expect(client.generateCalls[0].contents).toEqual([{ role: 'user', parts: [{ text: 'Q' }] }]);
  });
});

describe('createGeminiLlmProvider: cacheablePrefix あり', () => {
  it('created: caches.create を呼び、cachedContent 経由で prompt だけを送る', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 1_000 });
    const result = await provider.generate(cachedRequest());

    const key = buildPrefixCacheKey('area:a1:v3', 'SYS', 'スポット一覧', MODEL);
    expect(client.createCalls).toEqual([
      {
        model: MODEL,
        config: {
          systemInstruction: 'SYS',
          contents: [{ role: 'user', parts: [{ text: 'スポット一覧' }] }],
          displayName: key.slice(0, 128),
          ttl: '3600s',
          // 作成そのものの打ち切り（待ちを打ち切った後も、結果を覚えるためにここまで続ける）
          httpOptions: { timeout: CACHE_CREATE_ABORT_MS },
          abortSignal: expect.any(AbortSignal),
        },
      },
    ]);
    expect(client.generateCalls).toEqual([
      {
        model: MODEL,
        contents: [{ role: 'user', parts: [{ text: '質問: トイレはどこ？' }] }],
        config: {
          cachedContent: 'cachedContents/c0',
          responseMimeType: 'application/json',
          responseSchema: STAGE1_GENAI_SCHEMA,
          temperature: 0.1,
          maxOutputTokens: 2048,
        },
      },
    ]);
    expect(client.generateCalls[0].config).not.toHaveProperty('systemInstruction');
    expect(result.prefixCache).toEqual({ status: 'created', ref: 'cachedContents/c0' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('hit: TTL 内の 2 回目は caches.create を呼ばずに同じキャッシュを使う', async () => {
    let t = 0;
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t });
    await provider.generate(cachedRequest());
    t = 3600 * 1000 - 1;
    const second = await provider.generate(cachedRequest({ prompt: '別の質問' }));

    expect(client.createCalls).toHaveLength(1);
    expect(second.prefixCache).toEqual({ status: 'hit', ref: 'cachedContents/c0' });
    expect(client.generateCalls[1].config?.cachedContent).toBe('cachedContents/c0');
    expect(client.generateCalls[1].config).not.toHaveProperty('systemInstruction');
    expect(client.generateCalls[1].contents).toEqual([
      { role: 'user', parts: [{ text: '別の質問' }] },
    ]);
  });

  it('TTL 切れ: createdAt + ttlSeconds に達したら作り直す（ttlSeconds 指定も効く）', async () => {
    let t = 10_000;
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t });
    const req = cachedRequest({
      cacheablePrefix: { key: 'area:a1:v3', text: 'スポット一覧', ttlSeconds: 60 },
    });
    await provider.generate(req);
    expect(client.createCalls[0].config?.ttl).toBe('60s');

    t = 10_000 + 60 * 1000 - 1;
    expect((await provider.generate(req)).prefixCache?.status).toBe('hit');

    t = 10_000 + 60 * 1000;
    const expired = await provider.generate(req);
    expect(expired.prefixCache).toEqual({ status: 'created', ref: 'cachedContents/c1' });
    expect(client.createCalls).toHaveLength(2);
  });

  it('キャッシュを新しく作る前に、期限切れの項目を表からすべて消す', async () => {
    let t = 0;
    const table = new Map<string, PrefixCacheEntry>();
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheTable: table });
    const keyOf = (prefixKey: string, text: string) => buildPrefixCacheKey(prefixKey, 'SYS', text, MODEL);

    await provider.generate(cachedRequest({ cacheablePrefix: { key: 'area:a1:v1', text: 'A', ttlSeconds: 60 } }));
    await provider.generate(cachedRequest({ cacheablePrefix: { key: 'area:a2:v1', text: 'B' } }));
    expect([...table.keys()]).toEqual([keyOf('area:a1:v1', 'A'), keyOf('area:a2:v1', 'B')]);

    // hit（作成しない）では掃除しない
    t = 60 * 1000;
    await provider.generate(cachedRequest({ cacheablePrefix: { key: 'area:a2:v1', text: 'B' } }));
    expect(table.size).toBe(2);

    // 別の鍵の作成の前に、期限切れの A を消す
    await provider.generate(cachedRequest({ cacheablePrefix: { key: 'area:a3:v1', text: 'C' } }));
    expect([...table.keys()]).toEqual([keyOf('area:a2:v1', 'B'), keyOf('area:a3:v1', 'C')]);
    expect(table.get(keyOf('area:a3:v1', 'C'))).toEqual({
      name: 'cachedContents/c2',
      createdAt: 60 * 1000,
      ttlSeconds: 3600,
    });
  });

  it('期限切れの項目は、作り直しに失敗しても表に残らない', async () => {
    let t = 0;
    const table = new Map<string, PrefixCacheEntry>();
    const client = fakeClient({
      create: async (_params, index) => {
        if (index === 0) return { name: 'cachedContents/c0' };
        throw new Error('quota');
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheTable: table });
    const req = cachedRequest({ cacheablePrefix: { key: 'area:a1:v1', text: 'A', ttlSeconds: 60 } });

    await provider.generate(req);
    expect(table.size).toBe(1);

    t = 60 * 1000;
    expect((await provider.generate(req)).prefixCache).toEqual({ status: 'failed', ref: null });
    expect(table.size).toBe(0);
  });

  it('同じ key でも前置内容（text / systemInstruction）が違えば別キャッシュになる', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    const a = await provider.generate(cachedRequest());
    const b = await provider.generate(
      cachedRequest({ cacheablePrefix: { key: 'area:a1:v3', text: '現在地が違うスポット一覧' } }),
    );
    const c = await provider.generate(cachedRequest({ systemInstruction: 'SYS（現在地: 別の場所）' }));
    const a2 = await provider.generate(cachedRequest());

    expect(a.prefixCache).toEqual({ status: 'created', ref: 'cachedContents/c0' });
    expect(b.prefixCache).toEqual({ status: 'created', ref: 'cachedContents/c1' });
    expect(c.prefixCache).toEqual({ status: 'created', ref: 'cachedContents/c2' });
    expect(a2.prefixCache).toEqual({ status: 'hit', ref: 'cachedContents/c0' });
    const names = client.createCalls.map((p) => p.config?.displayName);
    expect(new Set(names).size).toBe(3);
  });

  it('鍵は prefix.key・前置内容の sha256・モデル名から作る', () => {
    const digest = createHash('sha256').update('SYS\0TEXT').digest('hex');
    expect(buildPrefixCacheKey('area:a1:v3', 'SYS', 'TEXT', 'm1')).toBe(
      `area:a1:v3:${digest}:mm1`,
    );
    const noSys = createHash('sha256').update('\0TEXT').digest('hex');
    expect(buildPrefixCacheKey('k', undefined, 'TEXT', 'm1')).toBe(`k:${noSys}:mm1`);
    expect(buildPrefixCacheKey('k', 'S', 'T', 'm1')).not.toBe(buildPrefixCacheKey('k', 'S', 'T', 'm2'));
  });

  it('displayName は 128 文字までに切り詰める', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    const longKey = `area:${'x'.repeat(200)}:v1`;
    await provider.generate(cachedRequest({ cacheablePrefix: { key: longKey, text: 'T' } }));
    const displayName = client.createCalls[0].config?.displayName ?? '';
    expect(displayName).toHaveLength(128);
    expect(displayName).toBe(buildPrefixCacheKey(longKey, 'SYS', 'T', MODEL).slice(0, 128));
  });

  it('failed（例外）: warn を記録し、text + "\\n\\n" + prompt を systemInstruction 付きで送る', async () => {
    const client = fakeClient({
      create: async () => {
        throw new Error('min token count');
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    const result = await provider.generate(cachedRequest());

    expect(result.prefixCache).toEqual({ status: 'failed', ref: null });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({
      event: 'chat.cache_create_failed',
      cacheKey: 'area:a1:v3',
      error: 'min token count',
      // HTTP ステータスの無い失敗は、やり直せば変わりうる失敗として短く覚える
      status: null,
      timedOut: false,
      skipCreateMs: CACHE_FAILURE_SHORT_MS,
    });
    expect(client.generateCalls).toEqual([
      {
        model: MODEL,
        contents: [{ role: 'user', parts: [{ text: 'スポット一覧\n\n質問: トイレはどこ？' }] }],
        config: {
          systemInstruction: 'SYS',
          responseMimeType: 'application/json',
          responseSchema: STAGE1_GENAI_SCHEMA,
          temperature: 0.1,
          maxOutputTokens: 2048,
        },
      },
    ]);
  });

  it('failed（name なし）: chat.cache_create_no_name を記録してフォールバックし、表には載せない（短い失敗として覚える）', async () => {
    const client = fakeClient({ create: async () => ({}) });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    const first = await provider.generate(cachedRequest());
    const second = await provider.generate(cachedRequest());

    expect(first.prefixCache).toEqual({ status: 'failed', ref: null });
    expect(second.prefixCache).toEqual({ status: 'skipped_recent_failure', ref: null });
    expect(client.createCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith({ event: 'chat.cache_create_no_name', cacheKey: 'area:a1:v3' });
    expect(client.generateCalls[0].contents).toEqual([
      { role: 'user', parts: [{ text: 'スポット一覧\n\n質問: トイレはどこ？' }] },
    ]);
    expect(client.generateCalls[0].config).not.toHaveProperty('cachedContent');
    expect(client.generateCalls[0].config?.systemInstruction).toBe('SYS');
  });

  it('キャッシュはインスタンス単位（別インスタンスとは共有しない）', async () => {
    const client = fakeClient();
    const p1 = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    const p2 = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    await p1.generate(cachedRequest());
    expect((await p2.generate(cachedRequest())).prefixCache?.status).toBe('created');
  });

  it('generateContent の例外はそのまま投げる（キャッシュ経路の再試行はしない）', async () => {
    const client = fakeClient();
    client.models.generateContent = async () => {
      throw new Error('cache expired on server');
    };
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    await expect(provider.generate(cachedRequest())).rejects.toThrow('cache expired on server');
  });
});

// 外から解決・失敗を決められる Promise（作成が進行中の状態を作るため）
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// SDK の ApiError と同じく、HTTP ステータスを status に持つ例外
const apiError = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });

const KEY = buildPrefixCacheKey('area:a1:v3', 'SYS', 'スポット一覧', MODEL);
const FALLBACK_CONTENTS = [{ role: 'user', parts: [{ text: 'スポット一覧\n\n質問: トイレはどこ？' }] }];

describe('createGeminiLlmProvider: 作成の失敗を覚える', () => {
  it('400 の失敗は TTL の間覚え、同じ鍵では作成を呼ばずに通常入力で送る（warn は失敗の 1 回だけ）。TTL を過ぎたらまた試す', async () => {
    let t = 0;
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async () => {
        throw apiError(400, 'The minimum token count to start explicit caching is 4096.');
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheFailureTable: failures });

    const first = await provider.generate(cachedRequest());
    expect(first.prefixCache).toEqual({ status: 'failed', ref: null });
    expect(warn).toHaveBeenCalledWith({
      event: 'chat.cache_create_failed',
      cacheKey: 'area:a1:v3',
      error: 'The minimum token count to start explicit caching is 4096.',
      status: 400,
      timedOut: false,
      skipCreateMs: 3600 * 1000,
    });
    expect(failures.get(KEY)).toEqual({ retryAt: 3600 * 1000, permanent: true });

    // 覚えている間: 作成を呼ばず、warn も出さず、前置部分と質問を 1 つの入力にして送る
    t = 3600 * 1000 - 1;
    const second = await provider.generate(cachedRequest());
    expect(second.prefixCache).toEqual({ status: 'skipped_recent_failure', ref: null });
    expect(client.createCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(client.generateCalls[1].contents).toEqual(FALLBACK_CONTENTS);
    expect(client.generateCalls[1].config?.systemInstruction).toBe('SYS');
    expect(client.generateCalls[1].config).not.toHaveProperty('cachedContent');

    // TTL を過ぎたら、また作成を試す
    t = 3600 * 1000;
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('failed');
    expect(client.createCalls).toHaveLength(2);
  });

  it('400 を覚える長さは、前置部分の ttlSeconds に合わせる', async () => {
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async () => {
        throw apiError(400);
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 1_000, cacheFailureTable: failures });
    await provider.generate(cachedRequest({ cacheablePrefix: { key: 'area:a1:v3', text: 'スポット一覧', ttlSeconds: 60 } }));
    expect(failures.get(KEY)).toEqual({ retryAt: 1_000 + 60 * 1000, permanent: true });
  });

  it('前置部分の内容（text・systemInstruction）が変われば鍵が変わり、また作成を試す', async () => {
    const client = fakeClient({
      create: async () => {
        throw apiError(400);
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    await provider.generate(cachedRequest());
    await provider.generate(cachedRequest());
    expect(client.createCalls).toHaveLength(1);

    const changedText = await provider.generate(
      cachedRequest({ cacheablePrefix: { key: 'area:a1:v3', text: 'スポットが増えた一覧' } }),
    );
    expect(changedText.prefixCache?.status).toBe('failed');
    expect(client.createCalls).toHaveLength(2);

    const changedSys = await provider.generate(cachedRequest({ systemInstruction: 'SYS（別の現在地）' }));
    expect(changedSys.prefixCache?.status).toBe('failed');
    expect(client.createCalls).toHaveLength(3);
  });

  it.each([
    ['403', apiError(403)],
    ['429', apiError(429)],
    ['5xx', apiError(503)],
    ['通信の失敗（status なし）', new Error('fetch failed')],
  ])('%s は短く覚え、CACHE_FAILURE_SHORT_MS がたつとまた試す', async (_label, error) => {
    let t = 0;
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async () => {
        throw error;
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheFailureTable: failures });

    await provider.generate(cachedRequest());
    expect(failures.get(KEY)).toEqual({ retryAt: CACHE_FAILURE_SHORT_MS, permanent: false });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ skipCreateMs: CACHE_FAILURE_SHORT_MS }));

    t = CACHE_FAILURE_SHORT_MS - 1;
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('skipped_recent_failure');
    expect(client.createCalls).toHaveLength(1);

    t = CACHE_FAILURE_SHORT_MS;
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('failed');
    expect(client.createCalls).toHaveLength(2);
  });

  it('Error 以外が投げられても、文字列にして warn に残し、短く覚える', async () => {
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async () => {
        throw 'socket hang up';
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0, cacheFailureTable: failures });
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('failed');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'socket hang up', status: null, skipCreateMs: CACHE_FAILURE_SHORT_MS }),
    );
    expect(failures.get(KEY)?.permanent).toBe(false);
  });

  it('systemInstruction が無い前置部分: 作成にも通常入力にも systemInstruction を付けない', async () => {
    const client = fakeClient({
      create: async () => {
        throw apiError(400);
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    await provider.generate(cachedRequest({ systemInstruction: undefined }));
    expect(client.createCalls[0].config).not.toHaveProperty('systemInstruction');
    expect(client.generateCalls[0].config).not.toHaveProperty('systemInstruction');
    expect(client.generateCalls[0].contents).toEqual(FALLBACK_CONTENTS);
  });

  it('作り直しに成功したら、覚えていた失敗を消す', async () => {
    let t = 0;
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async (_params, index) => {
        if (index === 0) throw apiError(429);
        return { name: 'cachedContents/ok' };
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheFailureTable: failures });
    await provider.generate(cachedRequest());
    expect(failures.size).toBe(1);

    t = CACHE_FAILURE_SHORT_MS;
    expect((await provider.generate(cachedRequest())).prefixCache).toEqual({
      status: 'created',
      ref: 'cachedContents/ok',
    });
    expect(failures.size).toBe(0);
  });

  it('失敗を覚えるときに期限の過ぎた項目を消し、件数が上限を超えたら古いものから捨てる', async () => {
    let t = 0;
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({
      create: async () => {
        throw apiError(429);
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheFailureTable: failures });
    const requestFor = (i: number) => cachedRequest({ cacheablePrefix: { key: `area:a${i}:v1`, text: `T${i}` } });
    const keyFor = (i: number) => buildPrefixCacheKey(`area:a${i}:v1`, 'SYS', `T${i}`, MODEL);

    // 期限の過ぎた項目は、次の失敗を覚えるときに消える
    await provider.generate(requestFor(0));
    t = CACHE_FAILURE_SHORT_MS;
    await provider.generate(requestFor(1));
    expect([...failures.keys()]).toEqual([keyFor(1)]);

    // 上限を超えたら、最も古い項目（keyFor(1)）から捨てる
    for (let i = 2; i <= CACHE_FAILURE_MAX_ENTRIES + 1; i++) {
      await provider.generate(requestFor(i));
    }
    expect(failures.size).toBe(CACHE_FAILURE_MAX_ENTRIES);
    expect(failures.has(keyFor(1))).toBe(false);
    expect(failures.has(keyFor(2))).toBe(true);

    // 捨てられた鍵は、また作成を試す
    const before = client.createCalls.length;
    await provider.generate(requestFor(1));
    expect(client.createCalls).toHaveLength(before + 1);
  });
});

describe('createGeminiLlmProvider: 同時の質問', () => {
  // 1 つ目の要求は作成を最大 5 秒待つ。本物の時計だと、機械が重いときに待ちが切れて結果が変わるので偽の時計で動かす
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('同じ鍵の作成が進行中なら、別の要求は作成を呼ばず、待たずに通常入力で送る。作成が終われば次から使う', async () => {
    const pending = deferred<{ name?: string }>();
    const client = fakeClient({ create: () => pending.promise });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });

    const firstPromise = provider.generate(cachedRequest());
    const second = await provider.generate(cachedRequest());
    expect(second.prefixCache).toEqual({ status: 'skipped_in_flight', ref: null });
    expect(client.createCalls).toHaveLength(1);
    // 1 つ目の作成を待たずに、2 つ目の生成だけが先に送られている
    expect(client.generateCalls).toHaveLength(1);
    expect(client.generateCalls[0].contents).toEqual(FALLBACK_CONTENTS);
    expect(warn).not.toHaveBeenCalled();

    pending.resolve({ name: 'cachedContents/shared' });
    expect((await firstPromise).prefixCache).toEqual({ status: 'created', ref: 'cachedContents/shared' });
    expect((await provider.generate(cachedRequest())).prefixCache).toEqual({
      status: 'hit',
      ref: 'cachedContents/shared',
    });
    expect(client.createCalls).toHaveLength(1);
  });
});

describe('createGeminiLlmProvider: caches.create の時間切れ', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('CACHE_CREATE_WAIT_MS 待っても返らなければ、短い失敗として覚えて通常入力で送る。作成は裏で続き、400 なら長く覚え直す', async () => {
    let t = 0;
    const pending = deferred<{ name?: string }>();
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({ create: () => pending.promise });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t, cacheFailureTable: failures });
    const timing: GenerateTiming = {};

    const firstPromise = provider.generate(cachedRequest({ timing }));
    await vi.advanceTimersByTimeAsync(CACHE_CREATE_WAIT_MS - 1);
    expect(client.generateCalls).toHaveLength(0);

    t = CACHE_CREATE_WAIT_MS;
    await vi.advanceTimersByTimeAsync(1);
    const first = await firstPromise;
    expect(first.prefixCache).toEqual({ status: 'failed', ref: null });
    expect(client.generateCalls[0].contents).toEqual(FALLBACK_CONTENTS);
    expect(warn).toHaveBeenCalledWith({
      event: 'chat.cache_create_timeout',
      cacheKey: 'area:a1:v3',
      waitMs: CACHE_CREATE_WAIT_MS,
    });
    expect(timing.prefixCacheCreateMs).toBe(CACHE_CREATE_WAIT_MS);
    expect(failures.get(KEY)).toEqual({ retryAt: CACHE_CREATE_WAIT_MS + CACHE_FAILURE_SHORT_MS, permanent: false });
    // 作成は中断していない
    expect(client.createCalls[0].config?.abortSignal?.aborted).toBe(false);

    // 次の要求は作成を試さない（作成は裏で続いているので、状態は進行中）
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('skipped_in_flight');

    // 裏の作成が 400 で終わったら、TTL の長さで覚え直す
    t = 20_000;
    pending.reject(apiError(400));
    await vi.advanceTimersByTimeAsync(0);
    expect(failures.get(KEY)).toEqual({ retryAt: 20_000 + 3600 * 1000, permanent: true });
    expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('skipped_recent_failure');
    expect(client.createCalls).toHaveLength(1);
  });

  // 作成の確定（400・成功）を、待ちの打ち切りと同じ 5 秒ちょうどに起こす。同じ時点でのどちらが先に処理されるかは
  // Promise の処理の段数で決まるので、打ち切りの前後に 0〜12 段ずらしたすべての順番で確かめる。
  // どの順番でも、作成が記録した結果（400 の長い失敗・成功の登録）を、待ちの打ち切り側の短い失敗で上書きしない。
  const OFFSETS = Array.from({ length: 13 }, (_, i) => i);
  const settleOrders = OFFSETS.flatMap((hops) => [
    { hops, createFirst: true },
    { hops, createFirst: false },
  ]);

  /** 待ちの打ち切りのタイマーを包み、同じ時点で作成も確定させる（hops 段だけずらす）。 */
  function settleAtWaitExpiry(settle: () => void, hops: number, createFirst: boolean) {
    const fakeSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number) => {
      if (ms !== CACHE_CREATE_WAIT_MS) return fakeSetTimeout(callback, ms);
      return fakeSetTimeout(() => {
        const [first, second] = createFirst ? [settle, callback] : [callback, settle];
        first();
        let chain = Promise.resolve();
        for (let i = 0; i < hops; i++) chain = chain.then(() => {});
        void chain.then(second);
      }, ms);
    }) as typeof setTimeout);
  }

  it.each(settleOrders)(
    '5 秒ちょうどに 400 が確定: 長い失敗が残る（ずらし $hops 段、作成が先: $createFirst）',
    async ({ hops, createFirst }) => {
      const pending = deferred<{ name?: string }>();
      const failures = new Map<string, PrefixCacheFailure>();
      const client = fakeClient({ create: () => pending.promise });
      const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0, cacheFailureTable: failures });
      settleAtWaitExpiry(() => pending.reject(apiError(400)), hops, createFirst);

      const firstPromise = provider.generate(cachedRequest());
      await vi.advanceTimersByTimeAsync(CACHE_CREATE_WAIT_MS);
      expect((await firstPromise).prefixCache).toEqual({ status: 'failed', ref: null });
      expect(failures.get(KEY)).toEqual({ retryAt: 3600 * 1000, permanent: true });
      expect((await provider.generate(cachedRequest())).prefixCache?.status).toBe('skipped_recent_failure');
      expect(client.createCalls).toHaveLength(1);
    },
  );

  it.each(settleOrders)(
    '5 秒ちょうどに成功が確定: キャッシュが登録され、失敗は残らない（ずらし $hops 段、作成が先: $createFirst）',
    async ({ hops, createFirst }) => {
      const pending = deferred<{ name?: string }>();
      const failures = new Map<string, PrefixCacheFailure>();
      const client = fakeClient({ create: () => pending.promise });
      const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0, cacheFailureTable: failures });
      settleAtWaitExpiry(() => pending.resolve({ name: 'cachedContents/edge' }), hops, createFirst);

      const firstPromise = provider.generate(cachedRequest());
      await vi.advanceTimersByTimeAsync(CACHE_CREATE_WAIT_MS);
      const first = await firstPromise;
      // 作成が先に終わっていれば、その場でキャッシュを使う。待ちの打ち切りが先なら、この 1 回は通常入力で送る
      const usedCache = first.prefixCache?.status === 'created';
      expect(first.prefixCache).toEqual(
        usedCache ? { status: 'created', ref: 'cachedContents/edge' } : { status: 'failed', ref: null },
      );
      expect(client.generateCalls[0].config?.cachedContent).toBe(usedCache ? 'cachedContents/edge' : undefined);
      expect(failures.size).toBe(0);
      expect((await provider.generate(cachedRequest())).prefixCache).toEqual({
        status: 'hit',
        ref: 'cachedContents/edge',
      });
    },
  );

  it('待ちを打ち切った後に作成が成功したら、次の要求からそのキャッシュを使う', async () => {
    const pending = deferred<{ name?: string }>();
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({ create: () => pending.promise });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0, cacheFailureTable: failures });

    const firstPromise = provider.generate(cachedRequest());
    await vi.advanceTimersByTimeAsync(CACHE_CREATE_WAIT_MS);
    expect((await firstPromise).prefixCache?.status).toBe('failed');

    pending.resolve({ name: 'cachedContents/late' });
    await vi.advanceTimersByTimeAsync(0);
    expect(failures.size).toBe(0);
    expect((await provider.generate(cachedRequest())).prefixCache).toEqual({
      status: 'hit',
      ref: 'cachedContents/late',
    });
  });

  it('作成が CACHE_CREATE_ABORT_MS までに終わらなければ中断し、時間切れの失敗として短く覚える', async () => {
    const failures = new Map<string, PrefixCacheFailure>();
    const client = fakeClient({ create: () => new Promise(() => {}) });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0, cacheFailureTable: failures });

    const firstPromise = provider.generate(cachedRequest());
    await vi.advanceTimersByTimeAsync(CACHE_CREATE_ABORT_MS);
    await firstPromise;
    expect(client.createCalls[0].config?.abortSignal?.aborted).toBe(true);
    expect(warn).toHaveBeenCalledWith({
      event: 'chat.cache_create_failed',
      cacheKey: 'area:a1:v3',
      error: `timeout after ${CACHE_CREATE_ABORT_MS}ms`,
      status: null,
      timedOut: true,
      skipCreateMs: CACHE_FAILURE_SHORT_MS,
    });
    expect(failures.get(KEY)?.permanent).toBe(false);
  });

  it('timeoutMs が CACHE_CREATE_WAIT_MS より短ければ、作成はその時間までしか待たず、残りが無ければ生成を呼ばずに時間切れ', async () => {
    let t = 0;
    const client = fakeClient({ create: () => new Promise(() => {}) });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t });

    const promise = provider.generate(cachedRequest({ timeoutMs: 2_000 }));
    const caught = promise.catch((e: unknown) => e);
    t = 2_000;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await caught).toMatchObject({ name: 'LlmProviderError', kind: 'timeout' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'chat.cache_create_timeout', waitMs: 2_000 }));
    expect(client.generateCalls).toHaveLength(0);
  });
});

describe('createGeminiLlmProvider: generateContent の時間切れ', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('timeoutMs を httpOptions.timeout と abortSignal で渡す（作成の待ちに使った分を引いた残り）', async () => {
    let t = 0;
    const client = fakeClient({
      create: async () => {
        t = 1_500;
        throw apiError(400);
      },
    });
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => t });
    const timing: GenerateTiming = {};
    await provider.generate(cachedRequest({ timeoutMs: 25_000, timing }));

    expect(timing.prefixCacheCreateMs).toBe(1_500);
    const config = client.generateCalls[0].config;
    expect(config?.httpOptions).toEqual({ timeout: 23_500 });
    expect(config?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(config?.abortSignal?.aborted).toBe(false);
  });

  it('キャッシュを使った・作成を飛ばしたときは、作成の所要時間を書かない', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    await provider.generate(cachedRequest());
    const timing: GenerateTiming = {};
    await provider.generate(cachedRequest({ timing }));
    expect(timing).toEqual({});
  });

  it('時間内に返らなければ中断し、kind が timeout の LlmProviderError を投げる', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    client.models.generateContent = async (params) => {
      client.generateCalls.push(params);
      return new Promise(() => {});
    };
    const provider = createGeminiLlmProvider({ client, model: MODEL });

    const promise = provider.generate({ prompt: 'Q', output: { format: 'text' }, timeoutMs: 25_000 });
    const caught = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(25_000);
    const error = await caught;
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(error).toMatchObject({ kind: 'timeout', cause: expect.objectContaining({ name: 'CallTimeoutError' }) });
    expect(client.generateCalls[0].config?.abortSignal?.aborted).toBe(true);
  });

  it('SDK 自身の中断（AbortError）も時間切れとして包み直す', async () => {
    const client = fakeClient();
    const aborted = new DOMException('This operation was aborted', 'AbortError');
    client.models.generateContent = async () => {
      throw aborted;
    };
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    const error = await provider.generate({ prompt: 'Q', output: { format: 'text' }, timeoutMs: 1_000 }).catch((e) => e);
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(error).toMatchObject({ kind: 'timeout', cause: aborted });
  });

  it('時間切れ以外の例外はそのまま投げる', async () => {
    const client = fakeClient();
    const failure = apiError(500, 'internal');
    client.models.generateContent = async () => {
      throw failure;
    };
    const provider = createGeminiLlmProvider({ client, model: MODEL });
    await expect(provider.generate({ prompt: 'Q', output: { format: 'text' }, timeoutMs: 1_000 })).rejects.toBe(failure);
  });
});

describe('createGeminiLlmProvider: thinking', () => {
  it('通常経路: thinkingBudget を config.thinkingConfig に載せ、ほかの項目と temperature は従来どおり', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, thinking: { thinkingBudget: 0 } });
    await provider.generate({
      systemInstruction: 'SYS',
      prompt: 'Q',
      output: { format: 'json', schema: STAGE1_SCHEMA },
      temperature: 0.3,
      maxOutputTokens: 8192,
    });
    expect(client.generateCalls[0].config).toEqual({
      systemInstruction: 'SYS',
      responseMimeType: 'application/json',
      responseSchema: STAGE1_GENAI_SCHEMA,
      temperature: 0.3,
      maxOutputTokens: 8192,
      thinkingConfig: { thinkingBudget: 0 },
    });
  });

  it('通常経路: thinkingLevel は SDK の ThinkingLevel 列挙に写す', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, thinking: { thinkingLevel: 'MINIMAL' } });
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    expect(client.generateCalls[0].config).toEqual({ thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } });
  });

  it('キャッシュ経路（created・hit）でも thinkingConfig を載せ、caches.create には載せない', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({
      client,
      model: MODEL,
      now: () => 0,
      thinking: { thinkingLevel: 'HIGH' },
    });
    const first = await provider.generate(cachedRequest());
    const second = await provider.generate(cachedRequest({ prompt: '別の質問' }));

    expect(first.prefixCache?.status).toBe('created');
    expect(second.prefixCache?.status).toBe('hit');
    for (const call of client.generateCalls) {
      expect(call.config).toEqual({
        cachedContent: 'cachedContents/c0',
        responseMimeType: 'application/json',
        responseSchema: STAGE1_GENAI_SCHEMA,
        temperature: 0.1,
        maxOutputTokens: 2048,
        thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      });
    }
    expect(client.createCalls).toHaveLength(1);
    expect(client.createCalls[0].config).not.toHaveProperty('thinkingConfig');
  });

  it('キャッシュ作成失敗のフォールバックでも thinkingConfig を載せる', async () => {
    const client = fakeClient({ create: async () => ({}) });
    const provider = createGeminiLlmProvider({ client, model: MODEL, thinking: { thinkingBudget: 8192 } });
    await provider.generate(cachedRequest());
    expect(client.generateCalls[0].config).not.toHaveProperty('cachedContent');
    expect(client.generateCalls[0].config?.thinkingConfig).toEqual({ thinkingBudget: 8192 });
  });

  it('thinking 省略時は通常経路・キャッシュ経路とも thinkingConfig を送らない', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, now: () => 0 });
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    await provider.generate(cachedRequest());
    expect(client.generateCalls).toHaveLength(2);
    for (const call of client.generateCalls) {
      expect(call.config).not.toHaveProperty('thinkingConfig');
    }
    expect(client.generateCalls[1].config?.cachedContent).toBe('cachedContents/c0');
  });

  it('リクエストごとに別の thinkingConfig オブジェクトを渡す（書き換えが次の呼び出しに漏れない）', async () => {
    const client = fakeClient();
    const provider = createGeminiLlmProvider({ client, model: MODEL, thinking: { thinkingBudget: 1024 } });
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    client.generateCalls[0].config!.thinkingConfig!.thinkingBudget = 1;
    await provider.generate({ prompt: 'Q', output: { format: 'text' } });
    expect(client.generateCalls[1].config?.thinkingConfig).toEqual({ thinkingBudget: 1024 });
  });
});

describe('toGenAiThinkingConfig', () => {
  it('thinkingBudget はそのまま写す', () => {
    expect(toGenAiThinkingConfig({ thinkingBudget: 24576 })).toEqual({ thinkingBudget: 24576 });
  });

  it.each([
    ['MINIMAL', ThinkingLevel.MINIMAL],
    ['LOW', ThinkingLevel.LOW],
    ['MEDIUM', ThinkingLevel.MEDIUM],
    ['HIGH', ThinkingLevel.HIGH],
  ] as const)('thinkingLevel %s は ThinkingLevel.%s（budget は入れない）', (level, expected) => {
    expect(toGenAiThinkingConfig({ thinkingLevel: level })).toEqual({ thinkingLevel: expected });
  });
});

describe('createDefaultGeminiLlmProvider', () => {
  const base = { project: 'test-project', location: 'us-central1' };

  it.each(['none', 'low', 'medium', 'high'] as const)(
    'effort（%s）を渡すと、表に無いモデルでは throw する',
    (effort) => {
      expect(() => createDefaultGeminiLlmProvider({ ...base, model: 'gemini-2.5-pro', effort })).toThrow(
        /"gemini-2\.5-pro" では Gemini の thinking への写像がありません/,
      );
    },
  );

  it('effort を渡し、表にあるモデルなら作れる', () => {
    const provider = createDefaultGeminiLlmProvider({ ...base, model: 'gemini-2.5-flash', effort: 'none' });
    expect(typeof provider.generate).toBe('function');
  });

  it('effort の省略時は表に無いモデルでも throw しない（thinking を送らない現行の挙動）', () => {
    const provider = createDefaultGeminiLlmProvider({ ...base, model: 'gemini-2.5-pro' });
    expect(typeof provider.generate).toBe('function');
  });
});

describe('toGenAiSchema', () => {
  it('各型と入れ子・required を変換する', () => {
    expect(
      toGenAiSchema({
        type: 'object',
        properties: {
          s: { type: 'string' },
          b: { type: 'boolean' },
          n: { type: 'number' },
          i: { type: 'integer' },
          list: {
            type: 'array',
            items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
          },
        },
        required: ['s', 'list'],
      }),
    ).toEqual({
      type: Type.OBJECT,
      properties: {
        s: { type: Type.STRING },
        b: { type: Type.BOOLEAN },
        n: { type: Type.NUMBER },
        i: { type: Type.INTEGER },
        list: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: { id: { type: Type.STRING } },
            required: ['id'],
          },
        },
      },
      required: ['s', 'list'],
    });
  });

  it('required が無ければ付けない', () => {
    const out = toGenAiSchema({ type: 'object', properties: {} });
    expect(out).toEqual({ type: Type.OBJECT, properties: {} });
    expect('required' in out).toBe(false);
  });
});

describe('応答の変換', () => {
  async function generateWith(response: GenAiResponseLike) {
    const provider = createGeminiLlmProvider({ client: fakeClient({ response }), model: MODEL });
    return provider.generate({ prompt: 'Q', output: { format: 'text' } });
  }

  it.each([
    ['STOP', 'stop'],
    ['MAX_TOKENS', 'max_tokens'],
    ['SAFETY', 'safety'],
    ['RECITATION', 'other'],
    ['FINISH_REASON_UNSPECIFIED', 'other'],
  ] as const)('finishReason %s → %s', async (raw, expected) => {
    const result = await generateWith({ text: 'x', candidates: [{ finishReason: raw }] });
    expect(result.finishReason).toBe(expected);
  });

  it('finishReason・candidates が無ければ null', async () => {
    expect((await generateWith({ text: 'x', candidates: [{}] })).finishReason).toBeNull();
    expect((await generateWith({ text: 'x' })).finishReason).toBeNull();
  });

  it('usageMetadata の各項目を TokenUsage に詰め替え、欠けた項目は 0', async () => {
    const full = await generateWith({
      text: 'x',
      usageMetadata: {
        promptTokenCount: 100,
        candidatesTokenCount: 20,
        thoughtsTokenCount: 5,
        toolUsePromptTokenCount: 3,
        cachedContentTokenCount: 80,
        totalTokenCount: 128,
      },
    });
    expect(full.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      reasoningTokens: 5,
      toolInputTokens: 3,
      cachedInputTokens: 80,
      totalTokens: 128,
    });
    const partial = await generateWith({ text: 'x', usageMetadata: { promptTokenCount: 7 } });
    expect(partial.usage).toEqual({
      inputTokens: 7,
      outputTokens: 0,
      reasoningTokens: 0,
      toolInputTokens: 0,
      cachedInputTokens: 0,
      totalTokens: 0,
    });
  });

  it('usageMetadata が無ければ usage は null', async () => {
    expect((await generateWith({ text: 'x' })).usage).toBeNull();
  });

  it('text が無ければ空文字', async () => {
    expect((await generateWith({})).text).toBe('');
  });

  it('text は SDK の getter（response.text）から読む', async () => {
    const response = {
      candidates: [{ finishReason: 'STOP' }],
      get text() {
        return 'getter-text';
      },
    };
    expect((await generateWith(response)).text).toBe('getter-text');
  });
});
