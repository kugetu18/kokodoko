import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { logger } from '@/lib/logger';
import { createFakeEmbeddingClient } from './fake';
import { EmbeddingError, __setEmbeddingClientForTest, getEmbeddingClient } from './index';

afterEach(() => {
  __setEmbeddingClientForTest(null);
});

/** 選択に関わる env をすべて空にする（実行環境の値を持ち込まない）。 */
function clearEmbeddingEnv(): void {
  for (const name of [
    'EMBEDDING_PROVIDER',
    'EMBEDDING_MODEL',
    'EMBEDDING_DIMENSIONS',
    'GEMINI_PROJECT_ID',
    'GEMINI_LOCATION',
  ]) {
    vi.stubEnv(name, '');
  }
}

function stubGeminiEnv(): void {
  vi.stubEnv('EMBEDDING_PROVIDER', 'gemini');
  vi.stubEnv('EMBEDDING_MODEL', 'gemini-embedding-001');
  vi.stubEnv('GEMINI_PROJECT_ID', 'test-project');
  vi.stubEnv('GEMINI_LOCATION', 'global');
}

beforeEach(() => {
  clearEmbeddingEnv();
});

describe('getEmbeddingClient', () => {
  it('EmbeddingError を再エクスポートしている', () => {
    expect(new EmbeddingError('auth', 'x').kind).toBe('auth');
  });

  it('フックで差し替えた実装を返す', () => {
    const fake = createFakeEmbeddingClient();
    __setEmbeddingClientForTest(fake);
    expect(getEmbeddingClient()).toBe(fake);
  });

  it('EMBEDDING_PROVIDER が未設定なら throw する', () => {
    expect(() => getEmbeddingClient()).toThrow(
      'EMBEDDING_PROVIDER を指定してください（gemini / none）。ハイブリッド検索では必須です',
    );
  });

  it('none なら null を返す（キャッシュされ、ログは 1 回）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    vi.stubEnv('EMBEDDING_PROVIDER', 'none');
    expect(getEmbeddingClient()).toBeNull();
    // 2 回目以降は env を読み直さない（キャッシュ済み）。
    vi.stubEnv('EMBEDDING_PROVIDER', '');
    expect(getEmbeddingClient()).toBeNull();
    expect(selectedCalls(info)).toEqual([
      {
        event: 'embedding.provider_selected',
        provider: 'none',
        model: null,
        dimensions: null,
        endpointHost: null,
      },
    ]);
  });

  it('値は大文字小文字・前後の空白を無視する', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', ' NONE ');
    expect(getEmbeddingClient()).toBeNull();
  });

  it('gemini: そろっていれば実装を作れて、同じインスタンスを返す（通信しない）', () => {
    stubGeminiEnv();
    vi.stubEnv('EMBEDDING_DIMENSIONS', '768');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const client = getEmbeddingClient();
      expect(client).toMatchObject({ provider: 'gemini', model: 'gemini-embedding-001', dimensions: 768 });
      expect(getEmbeddingClient()).toBe(client);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gemini: EMBEDDING_DIMENSIONS が未設定なら dimensions は undefined', () => {
    stubGeminiEnv();
    expect(getEmbeddingClient()?.dimensions).toBeUndefined();
  });

  it('gemini: EMBEDDING_MODEL が無ければ throw する', () => {
    stubGeminiEnv();
    vi.stubEnv('EMBEDDING_MODEL', '');
    expect(() => getEmbeddingClient()).toThrow('EMBEDDING_MODEL を指定してください');
  });

  it('gemini: GEMINI_PROJECT_ID / GEMINI_LOCATION が無ければ throw する', () => {
    stubGeminiEnv();
    vi.stubEnv('GEMINI_PROJECT_ID', '');
    expect(() => getEmbeddingClient()).toThrow(/GEMINI_PROJECT_ID/);
    vi.stubEnv('GEMINI_PROJECT_ID', 'test-project');
    vi.stubEnv('GEMINI_LOCATION', '');
    expect(() => getEmbeddingClient()).toThrow(/GEMINI_LOCATION/);
  });

  it('gemini: 不正な EMBEDDING_DIMENSIONS は throw する', () => {
    stubGeminiEnv();
    vi.stubEnv('EMBEDDING_DIMENSIONS', 'abc');
    expect(() => getEmbeddingClient()).toThrow(/EMBEDDING_DIMENSIONS/);
  });

  it('未知の EMBEDDING_PROVIDER は最初の呼び出しで throw する（値を文言に含める）', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'openai');
    expect(() => getEmbeddingClient()).toThrow(
      'EMBEDDING_PROVIDER の値が不正です（"openai"）。gemini / none のいずれかを指定してください。',
    );
  });

  it('失敗した生成はキャッシュしない（env を直せば次の呼び出しで作れる）', () => {
    stubGeminiEnv();
    vi.stubEnv('EMBEDDING_MODEL', '');
    expect(() => getEmbeddingClient()).toThrow();
    vi.stubEnv('EMBEDDING_MODEL', 'gemini-embedding-001');
    expect(getEmbeddingClient()).toMatchObject({ provider: 'gemini' });
  });

  it('__setEmbeddingClientForTest(null) で生成済みの実装も none のキャッシュも捨てる', () => {
    stubGeminiEnv();
    const first = getEmbeddingClient();
    expect(getEmbeddingClient()).toBe(first);
    __setEmbeddingClientForTest(null);
    const second = getEmbeddingClient();
    expect(second).not.toBe(first);

    __setEmbeddingClientForTest(null);
    vi.stubEnv('EMBEDDING_PROVIDER', 'none');
    expect(getEmbeddingClient()).toBeNull();
    __setEmbeddingClientForTest(null);
    vi.stubEnv('EMBEDDING_PROVIDER', '');
    expect(() => getEmbeddingClient()).toThrow(/EMBEDDING_PROVIDER/);
  });

  it('NODE_ENV=production では __setEmbeddingClientForTest が throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setEmbeddingClientForTest(createFakeEmbeddingClient())).toThrow();
    expect(() => __setEmbeddingClientForTest(null)).toThrow();
    vi.unstubAllEnvs();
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
    vi.stubEnv('EMBEDDING_PROVIDER', 'none');
    fresh.getEmbeddingClient();
    expect(getters.some((getter) => getter.mock.calls.length > 0)).toBe(true);
    fresh.__setEmbeddingClientForTest(null);
  });
});

function selectedCalls(info: MockInstance<typeof logger.info>): Array<Record<string, unknown>> {
  return info.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((payload) => payload.event === 'embedding.provider_selected');
}

describe('getEmbeddingClient: embedding.provider_selected ログ', () => {
  it('gemini: provider・model・dimensions・endpointHost を 1 回だけ出す（プロジェクト ID は出さない）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    stubGeminiEnv();
    vi.stubEnv('GEMINI_PROJECT_ID', 'secret-project-123');
    vi.stubEnv('EMBEDDING_DIMENSIONS', '768');
    getEmbeddingClient();
    getEmbeddingClient();
    const calls = selectedCalls(info);
    expect(calls).toEqual([
      {
        event: 'embedding.provider_selected',
        provider: 'gemini',
        model: 'gemini-embedding-001',
        dimensions: 768,
        endpointHost: 'aiplatform.googleapis.com',
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain('secret-project-123');
  });

  it('endpointHost は location で決まる（us / eu は多地域エンドポイント、それ以外は {location}-aiplatform）', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    stubGeminiEnv();
    for (const location of ['us', 'asia-northeast1']) {
      vi.stubEnv('GEMINI_LOCATION', location);
      __setEmbeddingClientForTest(null);
      getEmbeddingClient();
    }
    expect(selectedCalls(info).map((call) => [call.endpointHost, call.dimensions])).toEqual([
      ['aiplatform.us.rep.googleapis.com', null],
      ['asia-northeast1-aiplatform.googleapis.com', null],
    ]);
  });

  it('生成に失敗したときと差し替え中は出ない', () => {
    const info = vi.spyOn(logger, 'info').mockResolvedValue(undefined);
    expect(() => getEmbeddingClient()).toThrow();
    __setEmbeddingClientForTest(createFakeEmbeddingClient());
    getEmbeddingClient();
    expect(selectedCalls(info)).toHaveLength(0);
  });

  it('ログの出力が失敗（reject）しても getEmbeddingClient() は同期的に実装を返す', () => {
    vi.spyOn(logger, 'info').mockRejectedValue(new Error('stdout closed'));
    stubGeminiEnv();
    expect(getEmbeddingClient()).toMatchObject({ provider: 'gemini' });
  });
});
