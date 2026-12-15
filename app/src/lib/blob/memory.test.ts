import { describe, expect, it, vi } from 'vitest';
import { __setBlobStoreForTest } from './index';
import { createMemoryBlobStore } from './memory';
import { InvalidBlobKeyError } from './types';

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe('createMemoryBlobStore', () => {
  it('put した内容を getBytes で読める（文字列と Uint8Array の両方）', async () => {
    const store = createMemoryBlobStore();
    await store.put('a/text.txt', 'こんにちは', { contentType: 'text/plain' });
    await store.put('a/bin.dat', new Uint8Array([1, 2, 3]), { contentType: 'application/octet-stream' });
    expect(Buffer.from((await store.getBytes('a/text.txt'))!).toString('utf-8')).toBe('こんにちは');
    expect([...(await store.getBytes('a/bin.dat'))!]).toEqual([1, 2, 3]);
  });

  it('同じキーへの put は上書きする', async () => {
    const store = createMemoryBlobStore();
    await store.put('k', 'one', { contentType: 'text/plain' });
    await store.put('k', 'two', { contentType: 'text/html' });
    expect(Buffer.from((await store.getBytes('k'))!).toString()).toBe('two');
    expect((await store.head('k'))!.contentType).toBe('text/html');
  });

  it('存在しないキーは getBytes / head / openStream が null、exists が false', async () => {
    const store = createMemoryBlobStore();
    expect(await store.getBytes('nope')).toBeNull();
    expect(await store.head('nope')).toBeNull();
    expect(await store.openStream('nope')).toBeNull();
    expect(await store.exists('nope')).toBe(false);
  });

  it('head はメタデータを返す', async () => {
    const store = createMemoryBlobStore();
    await store.put('areas/x.png', new Uint8Array([9, 9]), { contentType: 'image/png' });
    const info = await store.head('areas/x.png');
    expect(info).toMatchObject({ key: 'areas/x.png', contentType: 'image/png', size: 2 });
    expect(typeof info!.updatedAt).toBe('number');
    expect(await store.exists('areas/x.png')).toBe(true);
  });

  it('openStream は本文とメタデータを返す', async () => {
    const store = createMemoryBlobStore();
    await store.put('areas/x.png', new Uint8Array([1, 2, 3, 4]), { contentType: 'image/png' });
    const blob = await store.openStream('areas/x.png');
    expect(blob!.contentType).toBe('image/png');
    expect([...(await readAll(blob!.body))]).toEqual([1, 2, 3, 4]);
  });

  it('空のオブジェクトも openStream で読める', async () => {
    const store = createMemoryBlobStore();
    await store.put('empty', '', { contentType: 'text/plain' });
    const blob = await store.openStream('empty');
    expect((await readAll(blob!.body)).byteLength).toBe(0);
  });

  it('getBytes が返す配列を書き換えても保存内容は変わらない', async () => {
    const store = createMemoryBlobStore();
    await store.put('k', new Uint8Array([1, 2]), { contentType: 'x/y' });
    (await store.getBytes('k'))![0] = 99;
    expect([...(await store.getBytes('k'))!]).toEqual([1, 2]);
  });

  it('delete は冪等（存在しなくても成功し、2 回目も成功する）', async () => {
    const store = createMemoryBlobStore();
    await expect(store.delete('nope')).resolves.toBeUndefined();
    await store.put('k', 'v', { contentType: 'text/plain' });
    await store.delete('k');
    await store.delete('k');
    expect(await store.exists('k')).toBe(false);
  });

  it('seed と keys()', async () => {
    const store = createMemoryBlobStore({
      'b/2': { body: 'x', contentType: 'text/plain' },
      'a/1': { body: 'y', contentType: 'text/plain' },
    });
    expect(store.keys()).toEqual(['a/1', 'b/2']);
  });

  describe('キー検証', () => {
    const badKeys = ['', '/abs', 'a/../b', '..', '.', 'a/./b', 'a//b', 'a/', 'a\\b', 'a\0b', 'a\rb', 'a\nb', 'a\x7fb'];

    it.each(badKeys)('不正なキー %j は全操作で InvalidBlobKeyError', async (key) => {
      const store = createMemoryBlobStore();
      await expect(store.put(key, 'x', { contentType: 't' })).rejects.toBeInstanceOf(InvalidBlobKeyError);
      await expect(store.getBytes(key)).rejects.toBeInstanceOf(InvalidBlobKeyError);
      await expect(store.head(key)).rejects.toBeInstanceOf(InvalidBlobKeyError);
      await expect(store.exists(key)).rejects.toBeInstanceOf(InvalidBlobKeyError);
      await expect(store.openStream(key)).rejects.toBeInstanceOf(InvalidBlobKeyError);
      await expect(store.delete(key)).rejects.toBeInstanceOf(InvalidBlobKeyError);
    });

    it('seed の不正キーは生成時に例外', () => {
      expect(() => createMemoryBlobStore({ '../x': { body: '', contentType: 't' } })).toThrow(
        InvalidBlobKeyError,
      );
    });
  });
});

describe('__setBlobStoreForTest', () => {
  it('NODE_ENV=production では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => __setBlobStoreForTest(createMemoryBlobStore())).toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
