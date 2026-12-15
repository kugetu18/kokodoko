/**
 * 登録した画像の保存先のキー（パス）の規則。
 *
 * 版つきのキー：areas/<エリアの ID>/<内容の SHA-256 の先頭 16 桁>.webp、spots/<スポットの ID>/<同じ>.webp
 * - 中身が変われば必ずキーも変わるので、配信でこの形のキーだけを長くキャッシュさせてよい
 *   （同じ URL の中身が後から変わることが無い）。
 * - 中身が同じならキーも同じなので、同じ画像を登録し直しても古い画像を消す必要が無い。
 * 版つきでないキー（areas/<ID>.<拡張子> のように、中身を差し替えても URL が変わるとは限らないもの）は、
 * 版つきと判定してはならない。配信（/api/maps/）も、版つきでないキーは返さない。
 */
import { createHash } from 'node:crypto';

export type ImageOwnerKind = 'area' | 'spot';

const PREFIX_BY_KIND: Readonly<Record<ImageOwnerKind, string>> = {
  area: 'areas',
  spot: 'spots',
};

/** 版として使う、内容の SHA-256（16 進）の桁数。16 桁＝64 ビットで、同じ持ち主の画像どうしの衝突は実用上起きない。 */
const VERSION_HEX_LENGTH = 16;

/** ID の最大文字数。 */
const MAX_OWNER_ID_LENGTH = 64;

/**
 * ID の形式の正規表現の本体：英数字・`_`・`-` だけ、先頭は英数字、1〜64 文字。
 * 採番（generateId の `<種類>_<英数字>`）はこの形に収まる。`/`・`.`・`..`・制御文字・空文字を含む値を
 * 通さないので、キーの階層がずれたり、キーの検証（assertValidBlobKey）に落ちたりしない。
 * 作る側と判定する側で同じ形を使い、作れるキーと版つきと判定されるキーを一致させる。
 */
const OWNER_ID_SOURCE = `[A-Za-z0-9][A-Za-z0-9_-]{0,${MAX_OWNER_ID_LENGTH - 1}}`;
const OWNER_ID_PATTERN = new RegExp(`^${OWNER_ID_SOURCE}$`);
const VERSIONED_KEY_PATTERN = new RegExp(
  `^(?:areas|spots)/${OWNER_ID_SOURCE}/[0-9a-f]{${VERSION_HEX_LENGTH}}\\.webp$`,
);

/** ID が想定の形でない。キーを作らずに失敗させる（文字を置き換えて作ると、別の ID と同じキーになりうるため）。 */
export class InvalidImageOwnerIdError extends Error {
  constructor(readonly id: string) {
    super(`画像の保存先に使えない ID です: ${JSON.stringify(id)}`);
    this.name = 'InvalidImageOwnerIdError';
  }
}

/**
 * 版つきのキーの画像のキャッシュの指定。パスに中身のハッシュが入っており、同じキーの中身は二度と変わらないので、
 * 1 年・immutable にする。配信の応答（/api/maps/）のヘッダーと、保存するオブジェクトの付帯情報の両方に使う。
 */
export const VERSIONED_IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** ID が、版つきのキーを作れる形か。登録の API が、変換などの重い処理の前に弾くために使う。 */
export function isValidImageOwnerId(ownerId: string): boolean {
  return OWNER_ID_PATTERN.test(ownerId);
}

/** 保存するバイト列（変換した後の WebP）から、版つきのキーを作る。 */
export function versionedImageKey(kind: ImageOwnerKind, ownerId: string, bytes: Uint8Array): string {
  if (!isValidImageOwnerId(ownerId)) throw new InvalidImageOwnerIdError(ownerId);
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, VERSION_HEX_LENGTH);
  return `${PREFIX_BY_KIND[kind]}/${ownerId}/${version}.webp`;
}

/** キーが版つきの形か。配信で、返してよいキーかの判定に使う（返すものはすべて長いキャッシュ（immutable）になる）。 */
export function isVersionedImageKey(key: string): boolean {
  return VERSIONED_KEY_PATTERN.test(key);
}
