import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// firebase-admin は static import せず vi.mock だけで差し替える（ESLint の境界制限のため）。
// 生成時に SDK の初期化と Firestore の取得が呼ばれるだけで、外部へは接続しないことを確かめる。
const sdk = vi.hoisted(() => ({
  initializeApp: vi.fn(),
  getApps: vi.fn(),
  getApp: vi.fn(),
  getFirestore: vi.fn(),
}));

vi.mock('firebase-admin/app', () => ({
  initializeApp: sdk.initializeApp,
  getApps: sdk.getApps,
  getApp: sdk.getApp,
}));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFirestore: sdk.getFirestore,
}));

// モジュールを読み込み直し、モジュールの変数（差し替え・選んだ実装のキャッシュ）をテストごとに切り離す。
// memory の保存先は globalThis に置くので、読み込み直しでは消えない。afterEach の __setRepositoriesForTest(null) で消す。
async function loadIndex() {
  vi.resetModules();
  return import('./index');
}

function unset(...names: string[]) {
  for (const name of names) vi.stubEnv(name, undefined);
}

beforeEach(() => {
  sdk.initializeApp.mockReset().mockReturnValue({ name: 'app' });
  sdk.getApps.mockReset().mockReturnValue([]);
  sdk.getApp.mockReset().mockReturnValue({ name: 'app' });
  sdk.getFirestore.mockReset().mockReturnValue({ collection: vi.fn() });
  unset('DATA_STORE', 'FIRESTORE_PROJECT_ID');
});

afterEach(async () => {
  vi.unstubAllEnvs(); // NODE_ENV=production のままだと差し替えを戻せない
  (await import('./index')).__setRepositoriesForTest(null);
});

describe('getRepositories', () => {
  it('モジュールを読み込むだけでは環境変数を読まず、SDK も呼ばない', async () => {
    vi.stubEnv('DATA_STORE', 'unknown-store');
    await expect(loadIndex()).resolves.toBeDefined();
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(sdk.getFirestore).not.toHaveBeenCalled();
  });

  it('__setRepositoriesForTest で差し替えた実装を返す（セレクタは読まない）', async () => {
    vi.stubEnv('DATA_STORE', 'unknown-store');
    const { getRepositories, __setRepositoriesForTest } = await loadIndex();
    const { createMemoryRepositories } = await import('./memory');
    const fake = createMemoryRepositories();
    __setRepositoriesForTest(fake);
    expect(getRepositories()).toBe(fake);
  });

  it('既定（DATA_STORE 未設定・空白）は firestore。FIRESTORE_PROJECT_ID を渡して生成し、キャッシュする', async () => {
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-1');
    const { getRepositories } = await loadIndex();
    const first = getRepositories();
    expect(typeof first.areas).toBe('object');
    expect(sdk.initializeApp).toHaveBeenCalledWith({ projectId: 'proj-1' });
    expect(getRepositories()).toBe(first);
    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
  });

  it('null を渡すと生成済みのキャッシュを捨て、次の取得で再生成される', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    const { getRepositories, __setRepositoriesForTest } = await loadIndex();
    const first = getRepositories();
    expect(getRepositories()).toBe(first);
    __setRepositoriesForTest(null);
    const second = getRepositories();
    expect(second).not.toBe(first);
    expect(getRepositories()).toBe(second);
  });

  it('モジュールを読み込んだ後に変えた接続変数が、取得時に使われる（読み込み直さない）', async () => {
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-at-load');
    const { getRepositories } = await loadIndex();
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-late');
    getRepositories();
    expect(sdk.initializeApp).toHaveBeenCalledWith({ projectId: 'proj-late' });
  });

  it('DATA_STORE は小文字化と trim をして解釈する', async () => {
    vi.stubEnv('DATA_STORE', ' Firestore\n');
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-1');
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).not.toThrow();
    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
  });

  it('firestore で FIRESTORE_PROJECT_ID が未設定なら、環境変数名を含めて throw し、キャッシュしない', async () => {
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).toThrow('FIRESTORE_PROJECT_ID');
    expect(() => getRepositories()).toThrow('FIRESTORE_PROJECT_ID');
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-1');
    expect(() => getRepositories()).not.toThrow();
  });

  it('未知の値は最初の呼び出しで throw し、失敗した生成はキャッシュしない', async () => {
    vi.stubEnv('DATA_STORE', 'mysql');
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).toThrow(
      'DATA_STORE の値が不正です（"mysql"）。firestore / memory のいずれかを指定してください。',
    );
    expect(() => getRepositories()).toThrow('DATA_STORE の値が不正です');
    vi.stubEnv('DATA_STORE', 'memory');
    expect(() => getRepositories()).not.toThrow();
  });

  it('memory はテスト（NODE_ENV=test）では返り、2 回目の呼び出しで同じインスタンスを返す', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    const { getRepositories } = await loadIndex();
    const first = getRepositories();
    expect(getRepositories()).toBe(first);
    expect(sdk.initializeApp).not.toHaveBeenCalled();
  });

  it('memory は NODE_ENV=production では throw し、キャッシュしない', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    vi.stubEnv('NODE_ENV', 'production');
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).toThrow(/DATA_STORE=memory.*NODE_ENV=production/);
    expect(() => getRepositories()).toThrow(/NODE_ENV=production/);
    vi.stubEnv('NODE_ENV', 'test');
    expect(() => getRepositories()).not.toThrow();
  });

  it('firestore は NODE_ENV=production でも選べる', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-1');
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).not.toThrow();
  });
});

// 開発サーバーは、ルートを初めて組み立てるときなどにモジュールを読み込み直す。memory のデータがそれで消えないこと。
describe('モジュールの読み込み直し', () => {
  it('memory は、読み込み直す前に保存したデータを、読み込み直した後も読める', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    const before = await loadIndex();
    const first = before.getRepositories();
    await first.areas.save({ id: 'a1', name: 'エリア1', createdAt: 1 });

    const after = await loadIndex();
    expect(after.getRepositories).not.toBe(before.getRepositories); // 本当に読み込み直している
    const second = after.getRepositories();
    expect(second).toBe(first);
    expect((await second.areas.get('a1'))?.name).toBe('エリア1');
  });

  it('読み込み直した後の __setRepositoriesForTest(null) が、読み込み直す前に作った memory の保存先も捨てる', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    const first = (await loadIndex()).getRepositories();
    await first.areas.save({ id: 'a1', name: 'エリア1', createdAt: 1 });

    const after = await loadIndex();
    after.__setRepositoriesForTest(null);
    const second = after.getRepositories();
    expect(second).not.toBe(first);
    expect(await second.areas.get('a1')).toBeNull();
  });

  it('firestore はモジュールごとに生成する（memory の保存先とは別に扱う）', async () => {
    vi.stubEnv('FIRESTORE_PROJECT_ID', 'proj-1');
    const first = (await loadIndex()).getRepositories();
    const second = (await loadIndex()).getRepositories();
    expect(second).not.toBe(first);
    expect(sdk.initializeApp).toHaveBeenCalledTimes(2);
  });

  it('memory を作った後でも、NODE_ENV=production で選ぶと throw する', async () => {
    vi.stubEnv('DATA_STORE', 'memory');
    (await loadIndex()).getRepositories();
    vi.stubEnv('NODE_ENV', 'production');
    const { getRepositories } = await loadIndex();
    expect(() => getRepositories()).toThrow(/DATA_STORE=memory.*NODE_ENV=production/);
  });
});

describe('__setRepositoriesForTest', () => {
  it('NODE_ENV=production では throw する', async () => {
    const { __setRepositoriesForTest } = await loadIndex();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setRepositoriesForTest(null)).toThrow();
  });
});
