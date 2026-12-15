import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { logger } from '@/lib/logger';
import { createFakeLlmProvider } from './fake';
import { __setLlmProviderForTest, getLlmProvider } from './index';

afterEach(() => {
  __setLlmProviderForTest(null);
});

describe('getLlmProvider / __setLlmProviderForTest', () => {
  // 実行環境の LLM 系の env（LLM_PROVIDER など）を持ち込まない。
  beforeEach(() => {
    clearLlmEnv();
  });

  it('フックで差し替えた実装を返す', async () => {
    const fake = createFakeLlmProvider({ respond: () => 'hello' });
    __setLlmProviderForTest(fake);
    expect(getLlmProvider()).toBe(fake);
    await expect(getLlmProvider().generate({ prompt: 'Q', output: { format: 'text' } })).resolves.toMatchObject({
      text: 'hello',
    });
  });

  it('null で差し替えを解除すると本番実装を作ろうとする（env は取得時に読む）', () => {
    __setLlmProviderForTest(createFakeLlmProvider({ respond: () => 'x' }));
    __setLlmProviderForTest(null);
    vi.stubEnv('GEMINI_PROJECT_ID', '');
    expect(() => getLlmProvider()).toThrow(/GEMINI_PROJECT_ID/);
  });

  it('env があれば本番実装を遅延生成し、同じインスタンスを返す', () => {
    vi.stubEnv('GEMINI_PROJECT_ID', 'test-project');
    vi.stubEnv('GEMINI_LOCATION', 'us-central1');
    vi.stubEnv('LLM_MODEL', 'gemini-2.5-flash');
    const first = getLlmProvider();
    expect(typeof first.generate).toBe('function');
    expect(getLlmProvider()).toBe(first);
    const fake = createFakeLlmProvider({ respond: () => 'x' });
    __setLlmProviderForTest(fake);
    expect(getLlmProvider()).toBe(fake);
  });

  it('NODE_ENV=production では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setLlmProviderForTest(createFakeLlmProvider({ respond: () => 'x' }))).toThrow();
    expect(() => __setLlmProviderForTest(null)).toThrow();
    vi.unstubAllEnvs();
  });
});

// ---- LLM_PROVIDER による切り替え ----

/** プロバイダ選択に関わる env をすべて空にする（実行環境の値を持ち込まない）。 */
function clearLlmEnv(): void {
  for (const name of [
    'LLM_PROVIDER',
    'LLM_MODEL',
    'LLM_EFFORT',
    'GEMINI_PROJECT_ID',
    'GEMINI_LOCATION',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'LLM_PRICE_INPUT_PER_M_USD',
    'LLM_PRICE_OUTPUT_PER_M_USD',
    'LLM_PRICE_CACHED_INPUT_PER_M_USD',
    'LLM_PRICE_CACHE_WRITE_PER_M_USD',
    'COST_ESTIMATE_USD_JPY',
  ]) {
    vi.stubEnv(name, '');
  }
}

function stubGeminiEnv(): void {
  vi.stubEnv('GEMINI_PROJECT_ID', 'test-project');
  vi.stubEnv('GEMINI_LOCATION', 'global');
  vi.stubEnv('LLM_MODEL', 'gemini-2.5-flash');
}

describe('getLlmProvider: LLM_PROVIDER による切り替え', () => {
  it('LLM_PROVIDER が未設定なら gemini（GEMINI_PROJECT_ID が無ければ throw、あれば作れる）', () => {
    clearLlmEnv();
    expect(() => getLlmProvider()).toThrow(/GEMINI_PROJECT_ID/);
    stubGeminiEnv();
    expect(typeof getLlmProvider().generate).toBe('function');
  });

  it('gemini を明示しても同じ', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    stubGeminiEnv();
    expect(typeof getLlmProvider().generate).toBe('function');
  });

  it('gemini: GEMINI_LOCATION が無ければ throw する', () => {
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('GEMINI_LOCATION', '');
    expect(() => getLlmProvider()).toThrow(/GEMINI_LOCATION/);
  });

  it('gemini: LLM_MODEL が無ければ throw する', () => {
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('LLM_MODEL', '');
    expect(() => getLlmProvider()).toThrow(/LLM_MODEL/);
  });

  it('gemini: 写像の表に無いモデルは effort によらず throw する', () => {
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('LLM_MODEL', 'gemini-2.5-pro');
    expect(() => getLlmProvider()).toThrow(/gemini-2\.5-pro/);
    vi.stubEnv('LLM_EFFORT', 'low');
    expect(() => getLlmProvider()).toThrow(/gemini-2\.5-pro/);
  });

  it('gemini: 不正な LLM_EFFORT は throw する', () => {
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('LLM_EFFORT', 'xhigh');
    expect(() => getLlmProvider()).toThrow(/LLM_EFFORT/);
  });

  it('gemini: LLM_EFFORT 未設定なら generateContent の config.thinkingConfig が { thinkingBudget: 0 } になる（thinking 無効が既定）', async () => {
    clearLlmEnv();
    stubGeminiEnv();
    // @google/genai は静的 import できない（ESLint の境界制限）ので、vi.doMock と動的 import だけで差し替える。
    const generateContent = vi.fn(async (_params: Record<string, unknown>) => ({
      text: '{"ok":true}',
      candidates: [{ finishReason: 'STOP' }],
    }));
    const clientOptions: unknown[] = [];
    vi.resetModules();
    vi.doMock('@google/genai', async (importOriginal) => {
      const actual = await importOriginal<Record<string, unknown>>();
      return {
        ...actual,
        GoogleGenAI: class {
          models = { generateContent };
          constructor(options: unknown) {
            clientOptions.push(options);
          }
        },
      };
    });
    try {
      const fresh = await import('./index');
      const result = await fresh.getLlmProvider().generate({
        systemInstruction: 'SYS',
        prompt: 'Q',
        output: { format: 'json', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } },
        temperature: 0.1,
        maxOutputTokens: 2048,
      });
      expect(result.text).toBe('{"ok":true}');
      expect(clientOptions).toEqual([{ vertexai: true, project: 'test-project', location: 'global' }]);
      expect(generateContent).toHaveBeenCalledTimes(1);
      const params = generateContent.mock.calls[0][0] as { model: string; config: Record<string, unknown> };
      expect(params.model).toBe('gemini-2.5-flash');
      expect(params.config.thinkingConfig).toEqual({ thinkingBudget: 0 });
      fresh.__setLlmProviderForTest(null);
    } finally {
      vi.doUnmock('@google/genai');
      vi.resetModules();
    }
  });

  it('openai: API キーが無ければ throw する', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    expect(() => getLlmProvider()).toThrow(/OPENAI_API_KEY/);
  });

  it('openai: LLM_MODEL が無ければ throw する', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'dummy');
    expect(() => getLlmProvider()).toThrow(/LLM_MODEL/);
  });

  it('openai: そろっていれば実装を作れる（通信しない）', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const provider = getLlmProvider();
    expect(typeof provider.generate).toBe('function');
    expect(getLlmProvider()).toBe(provider);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('anthropic: API キーが無ければ throw する', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    expect(() => getLlmProvider()).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('anthropic: LLM_MODEL が無ければ throw する', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    expect(() => getLlmProvider()).toThrow(/LLM_MODEL/);
  });

  it('anthropic: そろっていれば実装を作れる（通信しない）', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const provider = getLlmProvider();
    expect(typeof provider.generate).toBe('function');
    expect(getLlmProvider()).toBe(provider);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('未知の LLM_PROVIDER は最初の呼び出しで throw する（値を文言に含める）', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'mistral');
    expect(() => getLlmProvider()).toThrow(
      'LLM_PROVIDER の値が不正です（"mistral"）。gemini / openai / anthropic のいずれかを指定してください。',
    );
  });

  it('LLM_EFFORT=xhigh は openai・anthropic で throw する', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_EFFORT', 'xhigh');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    expect(() => getLlmProvider()).toThrow(/LLM_EFFORT/);
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    expect(() => getLlmProvider()).toThrow(/LLM_EFFORT/);
  });

  it('anthropic: 表に無いモデルに none（既定）を指定すると throw し、low なら作れる', () => {
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-opus-5-5');
    expect(() => getLlmProvider()).toThrow(/claude-opus-5-5/);
    vi.stubEnv('LLM_EFFORT', 'none');
    expect(() => getLlmProvider()).toThrow(/claude-opus-5-5/);
    vi.stubEnv('LLM_EFFORT', 'low');
    expect(typeof getLlmProvider().generate).toBe('function');
  });

  it('モジュールを読み込むだけでは env を読まない（取得時に初めて読む）', async () => {
    vi.resetModules();
    const { env: freshEnv } = await import('@/lib/env');
    const getters = (Object.keys(freshEnv) as Array<keyof typeof freshEnv>).map((key) =>
      vi.spyOn(freshEnv, key, 'get'),
    );
    expect(getters.length).toBeGreaterThan(0);
    const fresh = await import('./index');
    for (const getter of getters) expect(getter).not.toHaveBeenCalled();
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    fresh.getLlmProvider();
    expect(getters.some((getter) => getter.mock.calls.length > 0)).toBe(true);
    fresh.__setLlmProviderForTest(null);
  });

  it('__setLlmProviderForTest(null) で生成済みの実装も捨て、次の getLlmProvider() が作り直す', () => {
    clearLlmEnv();
    stubGeminiEnv();
    const first = getLlmProvider();
    expect(getLlmProvider()).toBe(first);
    __setLlmProviderForTest(null);
    const second = getLlmProvider();
    expect(second).not.toBe(first);
    expect(getLlmProvider()).toBe(second);
  });
});

describe('getLlmProvider: llm.provider_selected ログ', () => {
  function selectedCalls(info: MockInstance<typeof logger.info>): Array<Record<string, unknown>> {
    return info.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .filter((payload) => payload.event === 'llm.provider_selected');
  }

  it('生成したときに 1 回だけ出る（同じインスタンスを返す間は増えない）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('LLM_EFFORT', 'low');
    vi.stubEnv('LLM_PRICE_INPUT_PER_M_USD', '0.10');
    vi.stubEnv('LLM_PRICE_OUTPUT_PER_M_USD', '0.50');
    vi.stubEnv('LLM_PRICE_CACHED_INPUT_PER_M_USD', '0.01');
    vi.stubEnv('LLM_PRICE_CACHE_WRITE_PER_M_USD', '0.125');
    vi.stubEnv('COST_ESTIMATE_USD_JPY', '155');
    getLlmProvider();
    getLlmProvider();
    getLlmProvider();
    const calls = selectedCalls(info);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      event: 'llm.provider_selected',
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      effort: 'low',
      endpointHost: 'sdk-default',
      priceInputPerMUsd: 0.1,
      priceOutputPerMUsd: 0.5,
      priceCachedInputPerMUsd: 0.01,
      priceCacheWritePerMUsd: 0.125,
      usdJpy: 155,
    });
  });

  it('openai / anthropic は接続先のホスト名だけを endpointHost に出す（パス・ユーザー情報・キーは出さない）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-secret-key');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://user:pass@proxy.example.com:8443/v1/anthropic?token=t');
    getLlmProvider();
    __setLlmProviderForTest(null);
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-secret-key');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    getLlmProvider();
    __setLlmProviderForTest(null);
    vi.stubEnv('OPENAI_BASE_URL', 'http://localhost:4000/v1');
    getLlmProvider();
    const calls = selectedCalls(info);
    expect(calls.map((call) => [call.provider, call.endpointHost])).toEqual([
      ['anthropic', 'proxy.example.com'],
      ['openai', 'sdk-default'],
      ['openai', 'localhost'],
    ]);
    const logged = JSON.stringify(calls);
    for (const secret of ['secret-key', 'user', 'pass', 'token', '/v1']) {
      expect(logged).not.toContain(secret);
    }
  });

  it('openai / anthropic の接続先が URL として解釈できないときは、endpointHost を invalid-url にして値そのものは出さない', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'gpt-6-luna');
    vi.stubEnv('OPENAI_BASE_URL', 'not a url');
    getLlmProvider();
    __setLlmProviderForTest(null);
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy');
    vi.stubEnv('LLM_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'not a url');
    getLlmProvider();
    const calls = selectedCalls(info);
    expect(calls.map((call) => [call.provider, call.endpointHost])).toEqual([
      ['openai', 'invalid-url'],
      ['anthropic', 'invalid-url'],
    ]);
    expect(JSON.stringify(calls)).not.toContain('not a url');
  });

  it('gemini は model が LLM_MODEL、effort が実際の値（未設定は none）、未設定の単価は null、為替の既定は 150', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    stubGeminiEnv();
    getLlmProvider();
    __setLlmProviderForTest(null);
    vi.stubEnv('LLM_EFFORT', 'medium');
    getLlmProvider();
    expect(selectedCalls(info)).toEqual([
      {
        event: 'llm.provider_selected',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        effort: 'none',
        endpointHost: 'aiplatform.googleapis.com',
        priceInputPerMUsd: null,
        priceOutputPerMUsd: null,
        priceCachedInputPerMUsd: null,
        priceCacheWritePerMUsd: null,
        usdJpy: 150,
      },
      {
        event: 'llm.provider_selected',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        effort: 'medium',
        endpointHost: 'aiplatform.googleapis.com',
        priceInputPerMUsd: null,
        priceOutputPerMUsd: null,
        priceCachedInputPerMUsd: null,
        priceCacheWritePerMUsd: null,
        usdJpy: 150,
      },
    ]);
  });

  it('gemini の endpointHost は location が global 以外なら {location}-aiplatform.googleapis.com（プロジェクト ID・thinking は出さない）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('GEMINI_PROJECT_ID', 'secret-project-123');
    vi.stubEnv('GEMINI_LOCATION', 'asia-northeast1');
    getLlmProvider();
    const calls = selectedCalls(info);
    expect(calls.map((call) => call.endpointHost)).toEqual(['asia-northeast1-aiplatform.googleapis.com']);
    const logged = JSON.stringify(calls);
    expect(logged).not.toContain('secret-project-123');
    expect(logged).not.toContain('thinking');
  });

  it('gemini の endpointHost は location が us / eu なら aiplatform.{location}.rep.googleapis.com（SDK の多地域エンドポイント）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('GEMINI_LOCATION', 'us');
    getLlmProvider();
    expect(selectedCalls(info).map((call) => call.endpointHost)).toEqual(['aiplatform.us.rep.googleapis.com']);
  });

  it('不正な単価・為替は、その旨が分かる形で出る', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    stubGeminiEnv();
    vi.stubEnv('LLM_PRICE_INPUT_PER_M_USD', 'abc');
    vi.stubEnv('LLM_PRICE_OUTPUT_PER_M_USD', '-1');
    vi.stubEnv('COST_ESTIMATE_USD_JPY', 'x');
    getLlmProvider();
    expect(selectedCalls(info)[0]).toMatchObject({
      priceInputPerMUsd: { invalid: true, raw: 'abc', reason: 'not_a_number' },
      priceOutputPerMUsd: { invalid: true, raw: '-1', reason: 'negative' },
      usdJpy: { invalid: true, raw: 'x', reason: 'not_a_number' },
    });
  });

  it('生成に失敗したときは出ない。差し替え中も出ない', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    clearLlmEnv();
    vi.stubEnv('LLM_PROVIDER', 'openai');
    expect(() => getLlmProvider()).toThrow();
    __setLlmProviderForTest(createFakeLlmProvider({ respond: () => 'x' }));
    getLlmProvider();
    expect(selectedCalls(info)).toHaveLength(0);
  });

  it('ログの出力が失敗（reject）しても getLlmProvider() は同期的に実装を返す', () => {
    vi.spyOn(logger, 'info').mockRejectedValue(new Error('stdout closed'));
    clearLlmEnv();
    stubGeminiEnv();
    expect(typeof getLlmProvider().generate).toBe('function');
  });
});
