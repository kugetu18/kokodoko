/**
 * 画像の登録・削除の API（マップ・スポットの画像）で共通の処理。
 * - 変換の部品の例外を、応答の種類（400・500・503）と文言に対応づける。
 * - 同じ対象（同じエリアのマップ、同じスポットの画像）への登録・削除を、サーバーの中で 1 件ずつ順番に行う。
 * - 新しい画像の保存・記録の更新・古い画像の削除を、正しい順番で行い、記録が指している画像は消さない。
 */
import type { BlobStore } from '@/lib/blob/types';
import { formatError } from '@/lib/chat/errors';
import { logger } from '@/lib/logger';
import { ImageConversionBusyError, ImageInputError, convertImage, type ConvertedImage, type ImagePurpose } from './convert';
import { VERSIONED_IMAGE_CACHE_CONTROL } from './keys';
import { SerialQueueTimeoutError, runSerially } from './serial';

/** 変換がサーバー側で失敗したときに返す、固定の文言（詳細はサーバーのログにだけ出す）。 */
export const IMAGE_CONVERSION_FAILED_MESSAGE = '画像の変換に失敗しました。時間をおいてもう一度お試しください';

/** 順番待ちが長すぎて処理しなかったときに返す、固定の文言（503）。 */
export const IMAGE_BUSY_MESSAGE = '画像の処理が混み合っています。しばらくしてからもう一度お試しください';

/**
 * 同じ対象への処理の順番待ちの上限（10 秒）。過ぎたら処理せずに 503 にする。
 * - 数字は目安で、要求全体がサーバーの要求の打ち切り（60 秒）に収まることを保証するものではない。変換の順番待ちと
 *   変換（目安は約 32 秒）にこの待ちを足しても、残りに余裕があるように選んでいる。ただし、最初の記録の読み取り・
 *   受け取ったファイルの読み込み・保存先と記録の呼び出し（保存・記録の更新・古い画像の削除）の時間は含まず、
 *   それらの呼び出しには時間切れが無い。
 * - 自分の番になった処理（保存・記録の更新・古い画像の削除）には持ち時間を設けず、終わるまで番を渡さない。
 *   途中で番を渡すと処理が重なり、記録が指している画像を消したり、遅れて終わった古い登録が新しい登録の記録を
 *   上書きしたりしうるため。処理が止まったままになると、その対象への後続の要求はこの待ちの打ち切りですべて 503 になり、
 *   サーバーが入れ替わるまでその対象には登録・削除できない（重なりで記録や画像を壊すより、こちらを選ぶ）。
 */
export const IMAGE_TARGET_WAIT_MS = 10_000;

/** 警告のログに載せる、失敗の文言。 */
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type ConvertForUploadResult =
  | { ok: true; image: ConvertedImage }
  | { ok: false; status: 400 | 500 | 503; error: string };

/**
 * 受け取ったバイト列を WebP に変換する。
 * - 利用者の誤り（画像として読めない・対応しない形式・画素数の上限を超えた）は 400。文言は利用者向けの日本語で、
 *   内部の詳細（sharp の文言など）は含まない。
 * - 変換の順番待ちが長すぎたときは 503（混雑）。
 * - それ以外（書き出しの失敗・時間切れ・読み込みの段の想定外の失敗）は 500 の固定の文言にし、詳細はログにだけ出す。
 *   元の形式のまま保存する逃げ道は持たない（容量の大きい元の画像が残ると、軽くする目的に反するため）。
 */
export async function convertForUpload(
  bytes: Uint8Array,
  purpose: ImagePurpose,
  logSource: string,
): Promise<ConvertForUploadResult> {
  try {
    return { ok: true, image: await convertImage(bytes, purpose) };
  } catch (err) {
    if (err instanceof ImageInputError) return { ok: false, status: 400, error: err.message };
    if (err instanceof ImageConversionBusyError) {
      await logger.warn({ event: 'image.conversion_busy', source: logSource, error: messageOf(err) });
      return { ok: false, status: 503, error: IMAGE_BUSY_MESSAGE };
    }
    await logger.error({ event: 'image.conversion_failed', source: logSource, error: formatError(err) });
    return { ok: false, status: 500, error: IMAGE_CONVERSION_FAILED_MESSAGE };
  }
}

/**
 * 同じ対象（target。例：`area-map:<エリアの ID>`）への処理を、サーバーの中で 1 件ずつ順番に行う。
 * 「記録の読み直し → 保存 → 記録の更新 → 古い画像の削除」をこの中に入れる。変換は、時間がかかり、記録に
 * 依存しない（結果は受け取ったバイト列だけで決まる）ので、この外で先に済ませる。
 * 順番待ちが IMAGE_TARGET_WAIT_MS を過ぎたら SerialQueueTimeoutError を投げる（呼び出し側で 503 にする）。
 * 自分の番の処理が終わるまで次に番を渡さない（持ち時間の上限 holdLimitMs は指定しない）。処理が重なると、
 * 記録が指している画像を消したり、古い登録が新しい登録の記録を上書きしたりしうるため。
 */
export function withImageTargetLock<T>(target: string, task: () => Promise<T>): Promise<T> {
  return runSerially(`image-target:${target}`, task, { waitTimeoutMs: IMAGE_TARGET_WAIT_MS });
}

/** 順番待ちの打ち切りか（呼び出し側で 503 と IMAGE_BUSY_MESSAGE にする）。 */
export function isImageBusyError(err: unknown): boolean {
  return err instanceof SerialQueueTimeoutError;
}

/**
 * 画像を消す。ただし、消す直前に記録を読み直し、記録が今そのキーを指していれば消さない。
 * 同じ対象の順番待ちの外で記録が書き換わった場合（順番待ちを通らない更新や、サーバーが 2 台以上になったときなど）
 * でも、使われている画像を消さないための守り。
 * 記録を読み直せなかったときも、消さずに残す（消し残しは容量を使うだけだが、使われている画像を消すと表示が壊れる）。
 * 削除の失敗はログに残すだけにする。
 */
export async function deleteImageUnlessReferenced(input: {
  blobs: BlobStore;
  key: string;
  readCurrentKey: () => Promise<string | undefined>;
  /** ログの source に出す、呼び出し元（例：'spots:[id]:image:POST'）。 */
  logSource: string;
  /** ログに出す、何の削除か（例：'previous image'）。 */
  what: string;
}): Promise<void> {
  const { blobs, key, readCurrentKey, logSource, what } = input;
  let current: string | undefined;
  try {
    current = await readCurrentKey();
  } catch (err) {
    await logger.warn({
      event: 'image.delete_skipped',
      source: logSource,
      reason: 'reread_failed',
      target: what,
      key,
      error: messageOf(err),
    });
    return;
  }
  if (current === key) {
    await logger.warn({
      event: 'image.delete_skipped',
      source: logSource,
      reason: 'still_referenced',
      target: what,
      key,
    });
    return;
  }
  try {
    await blobs.delete(key);
  } catch (err) {
    await logger.warn({ event: 'image.delete_failed', source: logSource, target: what, key, error: messageOf(err) });
  }
}

export interface ReplaceStoredImageInput<T> {
  blobs: BlobStore;
  /** 新しい画像の保存先（版つきのキー）。 */
  key: string;
  image: ConvertedImage;
  /** 順番待ちの中で読み直した、今の記録が指している画像のキー（無ければ undefined）。 */
  previousKey: string | undefined;
  /** 記録を読み直して、今指している画像のキーを返す（削除の直前の確認に使う）。 */
  readCurrentKey: () => Promise<string | undefined>;
  /** 記録（DB）を新しいキーに更新する処理。 */
  commit: () => Promise<T>;
  /** ログの source に出す、呼び出し元。 */
  logSource: string;
}

/**
 * 「新しい画像を保存 → 記録を更新 → 古い画像を削除」の順で差し替える。withImageTargetLock の中で呼ぶ。
 * - 記録の更新に失敗したら、古い画像は消さない（記録はまだ古い画像を指しているため）。いま保存した新しい画像は
 *   消してから（記録がそれを指していれば消さない。消せなければログに残す）、失敗をそのまま投げる。
 * - 古い画像の削除の失敗はログに残すだけにする（記録は新しい画像を指しているので、登録は成功している）。
 * - 中身が同じ画像を登録し直すとキーも同じになるので、新しい画像も古い画像も消さない。
 */
export async function replaceStoredImage<T>(input: ReplaceStoredImageInput<T>): Promise<T> {
  const { blobs, key, image, previousKey, readCurrentKey, commit, logSource } = input;
  await blobs.put(key, image.bytes, {
    contentType: image.contentType,
    cacheControl: VERSIONED_IMAGE_CACHE_CONTROL,
  });

  // 記録の更新。失敗したら、記録が指していない新しい画像を片付けてから失敗を返す
  let result: T;
  try {
    result = await commit();
  } catch (err) {
    if (key !== previousKey) {
      await deleteImageUnlessReferenced({
        blobs,
        key,
        readCurrentKey,
        logSource,
        what: 'the new image after the record update failed',
      });
    }
    throw err;
  }

  // 記録が新しい画像を指した後で、古い画像を消す
  if (previousKey && previousKey !== key) {
    await deleteImageUnlessReferenced({ blobs, key: previousKey, readCurrentKey, logSource, what: 'previous image' });
  }
  return result;
}
