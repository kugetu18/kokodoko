/**
 * BlobStore の in-memory 実装（開発・テスト用。vitest には依存しない）。
 * index.ts からは BLOB_STORE=memory のときだけ使う。
 */
import { assertValidBlobKey } from './types';
import type { BlobInfo, BlobPutOptions, BlobReadStream, BlobStore } from './types';

type Entry = {
  bytes: Uint8Array;
  contentType: string;
  cacheControl?: string;
  updatedAt: number;
  etag: string;
};

export type MemoryBlobSeed = Record<
  string,
  { body: Uint8Array | string; contentType: string; cacheControl?: string }
>;

function toBytes(body: Uint8Array | string): Uint8Array {
  return typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
}

export function createMemoryBlobStore(seed?: MemoryBlobSeed): BlobStore & { keys(): string[] } {
  const entries = new Map<string, Entry>();
  let version = 0;

  const write = (key: string, body: Uint8Array | string, options: BlobPutOptions) => {
    assertValidBlobKey(key);
    version += 1;
    entries.set(key, {
      bytes: toBytes(body),
      contentType: options.contentType,
      cacheControl: options.cacheControl,
      updatedAt: Date.now(),
      etag: `memory-${version}`,
    });
  };

  const info = (key: string, entry: Entry): BlobInfo => ({
    key,
    contentType: entry.contentType,
    size: entry.bytes.byteLength,
    updatedAt: entry.updatedAt,
    etag: entry.etag,
  });

  for (const [key, value] of Object.entries(seed ?? {})) {
    write(key, value.body, { contentType: value.contentType, cacheControl: value.cacheControl });
  }

  return {
    keys() {
      return [...entries.keys()].sort();
    },

    async put(key, body, options) {
      write(key, body, options);
    },

    async getBytes(key) {
      assertValidBlobKey(key);
      const entry = entries.get(key);
      return entry ? new Uint8Array(entry.bytes) : null;
    },

    async head(key) {
      assertValidBlobKey(key);
      const entry = entries.get(key);
      return entry ? info(key, entry) : null;
    },

    async exists(key) {
      assertValidBlobKey(key);
      return entries.has(key);
    },

    async openStream(key): Promise<BlobReadStream | null> {
      assertValidBlobKey(key);
      const entry = entries.get(key);
      if (!entry) return null;
      const bytes = new Uint8Array(entry.bytes);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes.byteLength > 0) controller.enqueue(bytes);
          controller.close();
        },
      });
      return { ...info(key, entry), body };
    },

    async delete(key) {
      assertValidBlobKey(key);
      entries.delete(key);
    },
  };
}
