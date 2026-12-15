/**
 * Cloud Storage による BlobStore 実装。
 *
 * `@google-cloud/storage` を import してよいのはこのファイルだけ。
 * GCS 固有の事情（resumable: false、ignoreNotFound、404 → null の変換、
 * Node Readable → Web ReadableStream の変換）はここに閉じ込める。
 * 環境変数は読まない（バケット名は引数で受け取る。読むのは index.ts だけ）。
 */
import { Storage } from '@google-cloud/storage';
import type { Readable } from 'node:stream';
import { assertValidBlobKey } from './types';
import type { BlobInfo, BlobPutOptions, BlobReadStream, BlobStore } from './types';

/** GCS のメタデータのうち、このアダプタが読むものだけ。 */
export interface GcsMetadataLike {
  contentType?: string;
  size?: string | number;
  updated?: string;
  etag?: string;
}

/** File 互換の最小インターフェース。 */
export interface GcsFileLike {
  save(
    data: Uint8Array | string,
    options: {
      contentType: string;
      resumable: boolean;
      metadata?: { cacheControl: string };
    },
  ): Promise<unknown>;
  getMetadata(): Promise<[GcsMetadataLike, ...unknown[]]>;
  download(): Promise<[Buffer, ...unknown[]]>;
  exists(): Promise<[boolean, ...unknown[]]>;
  createReadStream(): Readable;
  delete(options: { ignoreNotFound: boolean }): Promise<unknown>;
}

/** Bucket 互換の最小インターフェース（テストでスタブを注入できる）。 */
export interface GcsBucketLike {
  file(name: string): GcsFileLike;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 404
  );
}

function toInfo(key: string, metadata: GcsMetadataLike): BlobInfo {
  const size = metadata.size === undefined ? null : Number(metadata.size);
  const updated = metadata.updated ? Date.parse(metadata.updated) : NaN;
  return {
    key,
    contentType: metadata.contentType ?? null,
    size: size !== null && Number.isFinite(size) ? size : null,
    updatedAt: Number.isNaN(updated) ? null : updated,
    etag: metadata.etag ?? null,
  };
}

function toWebStream(nodeStream: Readable): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        controller.enqueue(new Uint8Array(buf));
      });
      nodeStream.on('end', () => controller.close());
      nodeStream.on('error', (err) => controller.error(err));
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

export function createGcsBlobStoreFromBucket(bucket: GcsBucketLike): BlobStore {
  return {
    async put(key: string, body: Uint8Array | string, options: BlobPutOptions) {
      assertValidBlobKey(key);
      await bucket.file(key).save(body, {
        contentType: options.contentType,
        resumable: false,
        ...(options.cacheControl ? { metadata: { cacheControl: options.cacheControl } } : {}),
      });
    },

    async getBytes(key: string) {
      assertValidBlobKey(key);
      try {
        const [buf] = await bucket.file(key).download();
        return new Uint8Array(buf);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async head(key: string) {
      assertValidBlobKey(key);
      try {
        const [metadata] = await bucket.file(key).getMetadata();
        return toInfo(key, metadata);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async exists(key: string) {
      assertValidBlobKey(key);
      const [exists] = await bucket.file(key).exists();
      return exists;
    },

    async openStream(key: string): Promise<BlobReadStream | null> {
      assertValidBlobKey(key);
      const file = bucket.file(key);
      let metadata: GcsMetadataLike;
      try {
        [metadata] = await file.getMetadata();
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
      return { ...toInfo(key, metadata), body: toWebStream(file.createReadStream()) };
    },

    async delete(key: string) {
      assertValidBlobKey(key);
      await bucket.file(key).delete({ ignoreNotFound: true });
    },
  };
}

/** 本番用。Storage は初回の生成時に作る（トップレベルでは作らない）。 */
export function createGcsBlobStore(config: { bucketName: string }): BlobStore {
  const bucket = new Storage().bucket(config.bucketName);
  return createGcsBlobStoreFromBucket(bucket);
}
