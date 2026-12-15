import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// @google-cloud/storage は static import せず vi.mock だけで差し替える（ESLint の境界制限のため）。
const gcs = vi.hoisted(() => ({
  storageCtor: vi.fn(),
  bucket: vi.fn(),
}));

vi.mock('@google-cloud/storage', () => ({
  Storage: class {
    constructor(...args: unknown[]) {
      gcs.storageCtor(...args);
    }
    bucket(name: string) {
      return gcs.bucket(name);
    }
  },
}));

// モジュールを読み込み直し、モジュールの変数（差し替え・選んだ実装のキャッシュ）をテストごとに切り離す。
// memory の保存先は globalThis に置くので、読み込み直しでは消えない。afterEach の __setBlobStoreForTest(null) で消す。
async function loadIndex() {
  vi.resetModules();
  return import('./index');
}

function unset(...names: string[]) {
  for (const name of names) vi.stubEnv(name, undefined);
}

beforeEach(() => {
  gcs.storageCtor.mockReset();
  gcs.bucket.mockReset().mockReturnValue({ file: vi.fn() });
  unset('BLOB_STORE', 'GCS_BUCKET');
});

afterEach(async () => {
  vi.unstubAllEnvs(); // NODE_ENV=production のままだと差し替えを戻せない
  (await import('./index')).__setBlobStoreForTest(null);
});

describe('getBlobStore', () => {
  it('モジュールを読み込むだけでは環境変数を読まず、Storage も作らない', async () => {
    vi.stubEnv('BLOB_STORE', 'unknown-store');
    await expect(loadIndex()).resolves.toBeDefined();
    expect(gcs.storageCtor).not.toHaveBeenCalled();
  });

  it('__setBlobStoreForTest で差し替えた実装を返す（セレクタは読まない）', async () => {
    vi.stubEnv('BLOB_STORE', 'unknown-store');
    const { getBlobStore, __setBlobStoreForTest } = await loadIndex();
    const { createMemoryBlobStore } = await import('./memory');
    const fake = createMemoryBlobStore();
    __setBlobStoreForTest(fake);
    expect(getBlobStore()).toBe(fake);
  });

  it('既定（BLOB_STORE 未設定・空白）は gcs。GCS_BUCKET のバケットで生成し、キャッシュする', async () => {
    vi.stubEnv('GCS_BUCKET', 'bucket-1');
    const { getBlobStore } = await loadIndex();
    const first = getBlobStore();
    expect(typeof first.getBytes).toBe('function');
    expect(gcs.bucket).toHaveBeenCalledWith('bucket-1');
    expect(getBlobStore()).toBe(first);
    expect(gcs.storageCtor).toHaveBeenCalledTimes(1);
  });

  it('null を渡すと生成済みのキャッシュを捨て、次の取得で再生成される', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    const { getBlobStore, __setBlobStoreForTest } = await loadIndex();
    const first = getBlobStore();
    expect(getBlobStore()).toBe(first);
    __setBlobStoreForTest(null);
    const second = getBlobStore();
    expect(second).not.toBe(first);
    expect(getBlobStore()).toBe(second);
  });

  it('モジュールを読み込んだ後に変えた接続変数が、取得時に使われる（読み込み直さない）', async () => {
    vi.stubEnv('GCS_BUCKET', 'bucket-at-load');
    const { getBlobStore } = await loadIndex();
    vi.stubEnv('GCS_BUCKET', 'bucket-late');
    getBlobStore();
    expect(gcs.bucket).toHaveBeenCalledWith('bucket-late');
    expect(gcs.bucket).not.toHaveBeenCalledWith('bucket-at-load');
  });

  it('BLOB_STORE は小文字化と trim をして解釈する', async () => {
    vi.stubEnv('BLOB_STORE', ' GCS ');
    vi.stubEnv('GCS_BUCKET', 'bucket-1');
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).not.toThrow();
    expect(gcs.bucket).toHaveBeenCalledWith('bucket-1');
  });

  it('gcs で GCS_BUCKET が未設定なら、環境変数名を含めて throw し、キャッシュしない', async () => {
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).toThrow('GCS_BUCKET');
    expect(() => getBlobStore()).toThrow('GCS_BUCKET');
    expect(gcs.storageCtor).not.toHaveBeenCalled();
    vi.stubEnv('GCS_BUCKET', 'bucket-1');
    expect(() => getBlobStore()).not.toThrow();
  });

  it('未知の値は最初の呼び出しで throw し、失敗した生成はキャッシュしない', async () => {
    vi.stubEnv('BLOB_STORE', 's3');
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).toThrow(
      'BLOB_STORE の値が不正です（"s3"）。gcs / memory のいずれかを指定してください。',
    );
    expect(() => getBlobStore()).toThrow('BLOB_STORE の値が不正です');
    vi.stubEnv('BLOB_STORE', 'memory');
    expect(() => getBlobStore()).not.toThrow();
  });

  it('memory はテスト（NODE_ENV=test）では返り、2 回目の呼び出しで同じインスタンスを返す', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    const { getBlobStore } = await loadIndex();
    const first = getBlobStore();
    expect(getBlobStore()).toBe(first);
    expect(gcs.storageCtor).not.toHaveBeenCalled();
    await first.put('a.txt', 'x', { contentType: 'text/plain' });
    expect(await first.getBytes('a.txt')).not.toBeNull();
  });

  it('memory は NODE_ENV=production では throw し、キャッシュしない', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    vi.stubEnv('NODE_ENV', 'production');
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).toThrow(/BLOB_STORE=memory.*NODE_ENV=production/);
    expect(() => getBlobStore()).toThrow(/NODE_ENV=production/);
    vi.stubEnv('NODE_ENV', 'test');
    expect(() => getBlobStore()).not.toThrow();
  });

  it('gcs は NODE_ENV=production でも選べる', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('GCS_BUCKET', 'bucket-1');
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).not.toThrow();
  });
});

// 開発サーバーは、ルートを初めて組み立てるときなどにモジュールを読み込み直す。memory のファイルがそれで消えないこと。
describe('モジュールの読み込み直し', () => {
  it('memory は、読み込み直す前に保存したファイルを、読み込み直した後も読める', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    const before = await loadIndex();
    const first = before.getBlobStore();
    await first.put('a.txt', 'x', { contentType: 'text/plain' });

    const after = await loadIndex();
    expect(after.getBlobStore).not.toBe(before.getBlobStore); // 本当に読み込み直している
    const second = after.getBlobStore();
    expect(second).toBe(first);
    expect(await after.getText(second, 'a.txt')).toBe('x');
    expect(await after.getText(second, 'missing.txt')).toBeNull(); // 保存していないキーは null
  });

  it('読み込み直した後の __setBlobStoreForTest(null) が、読み込み直す前に作った memory の保存先も捨てる', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    const first = (await loadIndex()).getBlobStore();
    await first.put('a.txt', 'x', { contentType: 'text/plain' });

    const after = await loadIndex();
    after.__setBlobStoreForTest(null);
    const second = after.getBlobStore();
    expect(second).not.toBe(first);
    expect(await second.getBytes('a.txt')).toBeNull();
  });

  it('gcs はモジュールごとに生成する（memory の保存先とは別に扱う）', async () => {
    vi.stubEnv('GCS_BUCKET', 'bucket-1');
    const first = (await loadIndex()).getBlobStore();
    const second = (await loadIndex()).getBlobStore();
    expect(second).not.toBe(first);
    expect(gcs.storageCtor).toHaveBeenCalledTimes(2);
  });

  it('memory を作った後でも、NODE_ENV=production で選ぶと throw する', async () => {
    vi.stubEnv('BLOB_STORE', 'memory');
    (await loadIndex()).getBlobStore();
    vi.stubEnv('NODE_ENV', 'production');
    const { getBlobStore } = await loadIndex();
    expect(() => getBlobStore()).toThrow(/BLOB_STORE=memory.*NODE_ENV=production/);
  });
});

describe('__setBlobStoreForTest', () => {
  it('NODE_ENV=production では throw する', async () => {
    const { __setBlobStoreForTest } = await loadIndex();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setBlobStoreForTest(null)).toThrow();
  });
});
