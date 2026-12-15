export interface BlobPutOptions {
  /** 必須。例: 'image/png'、'text/plain; charset=utf-8'、'application/jsonl' */
  contentType: string;
  /** 任意。保存先がオブジェクト単位のキャッシュ指定を持てる場合だけ使う（GCS では metadata.cacheControl）。 */
  cacheControl?: string;
}

export interface BlobInfo {
  key: string;
  contentType: string | null;
  size: number | null;
  /** epoch ミリ秒。取得できない実装では null。 */
  updatedAt: number | null;
  etag: string | null;
}

export interface BlobReadStream extends BlobInfo {
  body: ReadableStream<Uint8Array>;
}

export class InvalidBlobKeyError extends Error {
  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`invalid blob key (${reason}): ${key}`);
    this.name = 'InvalidBlobKeyError';
  }
}

/**
 * キーの検証。全実装が各メソッドの冒頭で呼ぶ。違反なら InvalidBlobKeyError。
 * 拒否するもの: 空文字、先頭の '/'、'..' や '.' のセグメント、'\'、制御文字（NUL、CR、LF を含む
 * U+0000-U+001F と U+007F。GCS はオブジェクト名に CR / LF を使えない）、空のセグメント（'//'、末尾の '/' を含む）。
 * 将来ファイルシステム実装にする場合は、このほかに `path.resolve(root, key)` がルート配下にあることも確認する。
 */
export function assertValidBlobKey(key: string): void {
  if (key === '') throw new InvalidBlobKeyError(key, 'empty');
  if (key.startsWith('/')) throw new InvalidBlobKeyError(key, 'leading slash');
  if (key.includes('\\')) throw new InvalidBlobKeyError(key, 'backslash');
  // eslint-disable-next-line no-control-regex -- 制御文字の拒否が目的
  if (/[\x00-\x1f\x7f]/.test(key)) throw new InvalidBlobKeyError(key, 'control character');
  for (const segment of key.split('/')) {
    if (segment === '') throw new InvalidBlobKeyError(key, 'empty segment');
    if (segment === '.' || segment === '..') {
      throw new InvalidBlobKeyError(key, 'dot segment');
    }
  }
}

export interface BlobStore {
  /** 同じキーがあれば上書きする。Buffer は Uint8Array のサブクラスなのでそのまま渡せる。 */
  put(key: string, body: Uint8Array | string, options: BlobPutOptions): Promise<void>;
  /** 全体を読み出す。存在しなければ null。 */
  getBytes(key: string): Promise<Uint8Array | null>;
  /** メタデータだけを取得する。存在しなければ null。 */
  head(key: string): Promise<BlobInfo | null>;
  exists(key: string): Promise<boolean>;
  /** ストリームで読み出す（配信用）。存在しなければ null。 */
  openStream(key: string): Promise<BlobReadStream | null>;
  /** 存在しなくても成功する。 */
  delete(key: string): Promise<void>;
}
