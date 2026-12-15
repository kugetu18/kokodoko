import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createGcsBlobStoreFromBucket } from './gcsBlobStore';
import type { GcsBucketLike, GcsFileLike } from './gcsBlobStore';
import { InvalidBlobKeyError } from './types';

function notFound(): Error {
  return Object.assign(new Error('No such object'), { code: 404 });
}

function makeFile(overrides: Partial<GcsFileLike> = {}): GcsFileLike {
  return {
    save: vi.fn(async () => undefined),
    getMetadata: vi.fn(async () => {
      throw notFound();
    }),
    download: vi.fn(async () => {
      throw notFound();
    }),
    exists: vi.fn(async () => [false] as [boolean]),
    createReadStream: vi.fn(() => Readable.from([])),
    delete: vi.fn(async () => undefined),
    ...overrides,
  };
}

function makeBucket(files: Record<string, GcsFileLike> = {}): GcsBucketLike & { file: ReturnType<typeof vi.fn> } {
  return { file: vi.fn((name: string) => files[name] ?? makeFile()) };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<number[]> {
  return [...new Uint8Array(await new Response(stream).arrayBuffer())];
}

describe('createGcsBlobStoreFromBucket', () => {
  it('put は resumable: false と contentType、cacheControl を渡す', async () => {
    const file = makeFile();
    const store = createGcsBlobStoreFromBucket(makeBucket({ 'areas/a.png': file }));
    await store.put('areas/a.png', new Uint8Array([1]), {
      contentType: 'image/png',
      cacheControl: 'public, max-age=60',
    });
    expect(file.save).toHaveBeenCalledWith(new Uint8Array([1]), {
      contentType: 'image/png',
      resumable: false,
      metadata: { cacheControl: 'public, max-age=60' },
    });
  });

  it('put は cacheControl がなければ metadata を渡さない', async () => {
    const file = makeFile();
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    await store.put('k', 'x', { contentType: 'text/plain' });
    expect(file.save).toHaveBeenCalledWith('x', { contentType: 'text/plain', resumable: false });
  });

  it('404 は getBytes / head / openStream で null、exists で false', async () => {
    const store = createGcsBlobStoreFromBucket(makeBucket());
    expect(await store.getBytes('nope')).toBeNull();
    expect(await store.head('nope')).toBeNull();
    expect(await store.openStream('nope')).toBeNull();
    expect(await store.exists('nope')).toBe(false);
  });

  it('404 以外のエラーはそのまま投げる', async () => {
    const boom = Object.assign(new Error('forbidden'), { code: 403 });
    const file = makeFile({
      getMetadata: vi.fn(async () => {
        throw boom;
      }),
      download: vi.fn(async () => {
        throw boom;
      }),
    });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    await expect(store.head('k')).rejects.toBe(boom);
    await expect(store.getBytes('k')).rejects.toBe(boom);
    await expect(store.openStream('k')).rejects.toBe(boom);
  });

  it('getBytes は download の結果を Uint8Array で返す', async () => {
    const file = makeFile({ download: vi.fn(async () => [Buffer.from('abc')] as [Buffer]) });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    expect(Buffer.from((await store.getBytes('k'))!).toString()).toBe('abc');
  });

  it('head は GCS のメタデータを BlobInfo に変換する', async () => {
    const file = makeFile({
      getMetadata: vi.fn(
        async () =>
          [
            { contentType: 'image/png', size: '12', updated: '2026-01-02T03:04:05.000Z', etag: 'e1' },
          ] as [object],
      ),
    });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    expect(await store.head('k')).toEqual({
      key: 'k',
      contentType: 'image/png',
      size: 12,
      updatedAt: Date.parse('2026-01-02T03:04:05.000Z'),
      etag: 'e1',
    });
  });

  it('openStream は Node Readable を Web ストリームに変換する', async () => {
    const file = makeFile({
      getMetadata: vi.fn(async () => [{ contentType: 'image/png' }] as [object]),
      createReadStream: vi.fn(() => Readable.from([Buffer.from([1, 2]), Buffer.from([3])])),
    });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    const blob = await store.openStream('k');
    expect(blob!.contentType).toBe('image/png');
    expect(await readAll(blob!.body)).toEqual([1, 2, 3]);
  });

  it('openStream: 読み取り中の error は Web ストリーム側に伝播する', async () => {
    const source = new Readable({ read() {} });
    const file = makeFile({
      getMetadata: vi.fn(async () => [{ contentType: 'image/png' }] as [object]),
      createReadStream: vi.fn(() => source),
    });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    const blob = await store.openStream('k');
    const reader = blob!.body.getReader();
    source.push(Buffer.from([1, 2]));
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    const pending = reader.read();
    source.destroy(new Error('connection reset'));
    await expect(pending).rejects.toThrow('connection reset');
  });

  it('openStream: body.cancel() で元の Readable を destroy する', async () => {
    const source = new Readable({ read() {} });
    const destroy = vi.spyOn(source, 'destroy');
    const file = makeFile({
      getMetadata: vi.fn(async () => [{ contentType: 'image/png' }] as [object]),
      createReadStream: vi.fn(() => source),
    });
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    const blob = await store.openStream('k');
    await blob!.body.cancel();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(source.destroyed).toBe(true);
  });

  it('delete は ignoreNotFound: true で呼ぶ', async () => {
    const file = makeFile();
    const store = createGcsBlobStoreFromBucket(makeBucket({ k: file }));
    await store.delete('k');
    expect(file.delete).toHaveBeenCalledWith({ ignoreNotFound: true });
  });

  it('不正キーは GCS を呼ぶ前に InvalidBlobKeyError', async () => {
    const bucket = makeBucket();
    const store = createGcsBlobStoreFromBucket(bucket);
    await expect(store.getBytes('../x')).rejects.toBeInstanceOf(InvalidBlobKeyError);
    await expect(store.put('', 'x', { contentType: 't' })).rejects.toBeInstanceOf(InvalidBlobKeyError);
    expect(bucket.file).not.toHaveBeenCalled();
  });
});
