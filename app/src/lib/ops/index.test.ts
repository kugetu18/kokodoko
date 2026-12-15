import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeChatLogQuery } from './fake';

// google-auth-library は static import せず vi.hoisted の spy と vi.mock だけで扱う（ESLint の境界制限のため）。
const auth = vi.hoisted(() => ({ ctor: vi.fn(), getClient: vi.fn() }));
vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    constructor(options: unknown) {
      auth.ctor(options);
    }
    getClient() {
      return auth.getClient();
    }
  },
}));

function stubLogEnv(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    LOG_QUERY: undefined,
    LOG_GCP_PROJECT_ID: 'proj-1',
    LOG_SERVICE_NAME: undefined,
    ...overrides,
  };
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

// モジュールの状態（差し替え・キャッシュ）をテストごとに切り離す
async function loadIndex() {
  vi.resetModules();
  return import('./index');
}

beforeEach(() => {
  auth.ctor.mockReset();
  auth.getClient.mockReset();
});

afterEach(async () => {
  vi.unstubAllEnvs(); // NODE_ENV=production のままだと差し替えを戻せない
  (await import('./index')).__setChatLogQueryForTest(null);
});

describe('getChatLogQuery', () => {
  it('モジュールを読み込むだけでは環境変数を読まない', async () => {
    stubLogEnv({ LOG_QUERY: 'unknown-query', LOG_GCP_PROJECT_ID: '' });
    await expect(loadIndex()).resolves.toBeDefined();
    expect(auth.ctor).not.toHaveBeenCalled();
  });

  it('__setChatLogQueryForTest で差し替えた実装を返す', async () => {
    const { getChatLogQuery, __setChatLogQueryForTest } = await loadIndex();
    const fake = createFakeChatLogQuery();
    __setChatLogQueryForTest(fake);
    expect(getChatLogQuery()).toBe(fake);
  });

  it('null で差し替えを解除すると本番実装を生成しようとする（環境変数が未設定なら throw）', async () => {
    stubLogEnv({ LOG_GCP_PROJECT_ID: '' });
    const { getChatLogQuery, __setChatLogQueryForTest } = await loadIndex();
    __setChatLogQueryForTest(createFakeChatLogQuery());
    __setChatLogQueryForTest(null);
    expect(() => getChatLogQuery()).toThrow('LOG_GCP_PROJECT_ID');
  });

  describe('cloud-logging（既定）', () => {
    it('一度だけ生成してキャッシュする（生成時に外部へ接続しない。getClient は照会まで呼ばない）', async () => {
      stubLogEnv();
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const { getChatLogQuery } = await loadIndex();
      const first = getChatLogQuery();
      expect(getChatLogQuery()).toBe(first);
      expect(typeof first.recentChats).toBe('function');
      expect(auth.ctor).toHaveBeenCalledTimes(1);
      expect(auth.ctor).toHaveBeenCalledWith({ scopes: 'https://www.googleapis.com/auth/logging.read' });
      expect(auth.getClient).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('LOG_QUERY は小文字化と trim をして解釈する', async () => {
      stubLogEnv({ LOG_QUERY: ' Cloud-Logging ' });
      const { getChatLogQuery } = await loadIndex();
      expect(() => getChatLogQuery()).not.toThrow();
      expect(auth.ctor).toHaveBeenCalledTimes(1);
    });

    it('LOG_GCP_PROJECT_ID が未設定なら throw し、キャッシュしない', async () => {
      stubLogEnv({ LOG_GCP_PROJECT_ID: undefined });
      const { getChatLogQuery } = await loadIndex();
      expect(() => getChatLogQuery()).toThrow('LOG_GCP_PROJECT_ID');
      expect(() => getChatLogQuery()).toThrow('LOG_GCP_PROJECT_ID');
      expect(auth.ctor).not.toHaveBeenCalled();
      vi.stubEnv('LOG_GCP_PROJECT_ID', 'proj-1');
      expect(() => getChatLogQuery()).not.toThrow();
      expect(auth.ctor).toHaveBeenCalledTimes(1);
    });

    it('LOG_SERVICE_NAME を照会のフィルタに使う（未設定なら kokodoko）', async () => {
      stubLogEnv({ LOG_SERVICE_NAME: 'svc-x' });
      auth.getClient.mockResolvedValue({ getRequestHeaders: async () => ({ Authorization: 'Bearer t' }) });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
      const { getChatLogQuery } = await loadIndex();
      await getChatLogQuery().recentChats({ limit: 1 });
      expect(String(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).filter)).toContain('"svc-x"');

      vi.stubEnv('LOG_SERVICE_NAME', undefined);
      const reloaded = await loadIndex();
      await reloaded.getChatLogQuery().recentChats({ limit: 1 });
      expect(String(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)).filter)).toContain('"kokodoko"');
    });

    it('モジュールを読み込んだ後に LOG_SERVICE_NAME を設定しても、取得時の値が照会のフィルタに入る（読み込み時に読まない）', async () => {
      stubLogEnv();
      auth.getClient.mockResolvedValue({ getRequestHeaders: async () => ({ Authorization: 'Bearer t' }) });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
      const { getChatLogQuery } = await loadIndex(); // ここで読み込み、以降は読み込み直さない
      vi.stubEnv('LOG_SERVICE_NAME', 'svc-late');
      await getChatLogQuery().recentChats({ limit: 1 });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const filter = String(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).filter);
      expect(filter).toContain('"svc-late"');
      expect(filter).not.toContain('kokodoko');
    });

    it('NODE_ENV=production でも選べる', async () => {
      stubLogEnv();
      vi.stubEnv('NODE_ENV', 'production');
      const { getChatLogQuery } = await loadIndex();
      expect(() => getChatLogQuery()).not.toThrow();
    });
  });

  describe('none', () => {
    it('LOG_GCP_PROJECT_ID を読まず、GoogleAuth も作らない。全メソッドが supported: false を返す', async () => {
      stubLogEnv({ LOG_QUERY: 'none', LOG_GCP_PROJECT_ID: undefined });
      const { getChatLogQuery } = await loadIndex();
      const first = getChatLogQuery();
      expect(getChatLogQuery()).toBe(first);
      expect(auth.ctor).not.toHaveBeenCalled();
      await expect(first.recentChats({ limit: 1 })).resolves.toEqual({ supported: false });
    });

    it('NODE_ENV=production でも選べる', async () => {
      stubLogEnv({ LOG_QUERY: 'none', LOG_GCP_PROJECT_ID: undefined });
      vi.stubEnv('NODE_ENV', 'production');
      const { getChatLogQuery } = await loadIndex();
      expect(() => getChatLogQuery()).not.toThrow();
      expect(auth.ctor).not.toHaveBeenCalled();
    });
  });

  it('未知の値は最初の呼び出しで throw し、失敗した生成はキャッシュしない', async () => {
    stubLogEnv({ LOG_QUERY: 'datadog' });
    const { getChatLogQuery } = await loadIndex();
    expect(() => getChatLogQuery()).toThrow(
      'LOG_QUERY の値が不正です（"datadog"）。cloud-logging / none のいずれかを指定してください。',
    );
    expect(() => getChatLogQuery()).toThrow('LOG_QUERY の値が不正です');
    expect(auth.ctor).not.toHaveBeenCalled();
    vi.stubEnv('LOG_QUERY', 'none');
    expect(() => getChatLogQuery()).not.toThrow();
  });
});

describe('__setChatLogQueryForTest', () => {
  it('NODE_ENV=production では throw する', async () => {
    const { __setChatLogQueryForTest } = await loadIndex();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setChatLogQueryForTest(createFakeChatLogQuery())).toThrow();
  });
});
