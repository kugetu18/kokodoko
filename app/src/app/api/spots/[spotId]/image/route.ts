/**
 * スポット画像のアップロード / 削除（任意項目）。
 *
 * POST   /api/spots/[spotId]/image  → multipart で画像を受け取り、WebP に変換して保存し imagePath を更新
 * DELETE /api/spots/[spotId]/image  → 画像オブジェクトと imagePath を削除
 *
 * 配信は既存プロキシ（/api/maps/[...path]）をそのまま流用する（spots/ も同バケットなので追加ルート不要）。
 * マップ画像と異なり aspectRatio は不要（詳細カードでの自由表示のため）。
 *
 * 受け取った画像はサーバーで WebP に変換し、版つきのキー（spots/<スポットの ID>/<内容のハッシュ>.webp）に保存する。
 * 合否はファイルの中身で決める（申告の MIME と大きさの確認は、明らかに対象外のものを早く弾くためだけに行う）。
 *
 * 新規スポット作成時は spotId が未確定なので、画像は「保存済みスポットの編集」から
 * このルートでアタッチする運用（MapUploader がエリアと分離しているのと同じ思想）。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { declaredBodyExceeds, INVALID_MULTIPART_MESSAGE } from '@/lib/adminInput';
import { getBlobStore } from '@/lib/blob';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { isValidImageOwnerId, versionedImageKey } from '@/lib/image/keys';
import {
  IMAGE_BUSY_MESSAGE,
  convertForUpload,
  deleteImageUnlessReferenced,
  isImageBusyError,
  replaceStoredImage,
  withImageTargetLock,
} from '@/lib/image/upload';
import { logger } from '@/lib/logger';

type Params = { params: Promise<{ spotId: string }> };

const ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
/** 本文（multipart）全体の申告の大きさの上限。ファイルの上限に、区切りや項目名の分の余裕（1 MB）を足す。 */
const MAX_REQUEST_BYTES = MAX_BYTES + 1024 * 1024;
/** 大きさの上限を超えたときの文言。 */
const TOO_LARGE_MESSAGE = `ファイルサイズは ${MAX_BYTES / 1024 / 1024}MB 以下にしてください`;
const LOG_SOURCE = 'spots:[id]:image:POST';
const DELETE_LOG_SOURCE = 'spots:[id]:image:DELETE';

/** 警告のログに載せる、失敗の文言。 */
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 同じスポットの画像への登録・削除の順番待ちのキー。 */
const lockTarget = (spotId: string) => `spot-image:${spotId}`;

/** 順番待ちが長すぎたときの応答（503）。 */
async function busyResponse(logSource: string, error: unknown) {
  await logger.warn({ event: 'spots.image_busy', source: logSource, error: messageOf(error) });
  return NextResponse.json({ success: false, error: IMAGE_BUSY_MESSAGE }, { status: 503 });
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { spotId } = await params;

    // 保存先のキーを作れない形の ID は、存在しないスポットと同じ扱いにする
    if (!isValidImageOwnerId(spotId)) {
      return NextResponse.json({ success: false, error: 'spot not found' }, { status: 404 });
    }
    // 申告の大きさが上限を大きく超える要求は、本文を読み込む前に断る（申告が無い・偽りの場合は、読み込んだ後の検査で弾く）
    if (declaredBodyExceeds(request, MAX_REQUEST_BYTES)) {
      return NextResponse.json({ success: false, error: TOO_LARGE_MESSAGE }, { status: 413 });
    }
    const { spots } = getRepositories();
    const spot = await spots.get(spotId);
    if (!spot) {
      return NextResponse.json({ success: false, error: 'spot not found' }, { status: 404 });
    }

    // multipart として読めない本文（JSON・壊れた区切り・途中で切れた本文など）は、入力の誤りとして 400 にする。
    // 例外にするのは読み取りだけで、この後の変換や保存の失敗は今までどおり 500 にする
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (error) {
      await logger.warn({ event: 'spots.image_invalid_body', error: messageOf(error) });
      return NextResponse.json({ success: false, error: INVALID_MULTIPART_MESSAGE }, { status: 400 });
    }
    const file = formData.get('file');

    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: 'file が必要です' }, { status: 400 });
    }
    if (!ALLOWED_MIME.includes(file.type)) {
      return NextResponse.json(
        { success: false, error: `対応形式は PNG / JPEG / WebP です（受領: ${file.type}）` },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ success: false, error: TOO_LARGE_MESSAGE }, { status: 400 });
    }

    // WebP に変換する（画像として読めないものは 400、変換の失敗は 500。元の形式では保存しない）
    const converted = await convertForUpload(new Uint8Array(await file.arrayBuffer()), 'spot', LOG_SOURCE);
    if (!converted.ok) {
      return NextResponse.json({ success: false, error: converted.error }, { status: converted.status });
    }
    const objectPath = versionedImageKey('spot', spotId, converted.image.bytes);

    // 同じスポットの画像への処理は 1 件ずつ。順番が来たら記録を読み直し、その値を「前の画像」として使う
    // （変換の前に読んだ値は、待っている間に別の登録や削除で変わっているかもしれないため）。
    // 保存 → 記録の更新 → 古い画像の削除
    const readCurrentKey = async () => (await spots.get(spotId))?.imagePath;
    const found = await withImageTargetLock(lockTarget(spotId), async () => {
      const current = await spots.get(spotId);
      if (!current) return false;
      await replaceStoredImage({
        blobs: getBlobStore(),
        key: objectPath,
        image: converted.image,
        previousKey: current.imagePath,
        readCurrentKey,
        commit: () => spots.update(spotId, { imagePath: objectPath }),
        logSource: LOG_SOURCE,
      });
      return true;
    });
    // 変換している間にスポットが消された
    if (!found) {
      return NextResponse.json({ success: false, error: 'spot not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, imagePath: objectPath });
  } catch (error) {
    if (isImageBusyError(error)) return busyResponse(LOG_SOURCE, error);
    await logger.error({ event: 'spots.image_upload_failed', error: formatError(error) });
    return NextResponse.json(
      { success: false, error: 'failed to upload spot image' },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  try {
    const { spotId } = await params;
    // 保存先のキーを作れない形の ID は、読まずに存在しないスポットと同じ扱いにする
    if (!isValidImageOwnerId(spotId)) {
      return NextResponse.json({ success: false, error: 'spot not found' }, { status: 404 });
    }
    const { spots } = getRepositories();

    // 登録と同じ順番待ちの中で、記録を読み直してから「記録の更新 → 画像の削除」の順に行う。
    // 記録の更新に失敗したら画像は消さない（記録がまだ画像を指しているため）。画像の削除の失敗はログに残して成功にする
    const found = await withImageTargetLock(lockTarget(spotId), async () => {
      const spot = await spots.get(spotId);
      if (!spot) return false;
      const prev = spot.imagePath;
      await spots.update(spotId, { imagePath: null });
      if (prev) {
        await deleteImageUnlessReferenced({
          blobs: getBlobStore(),
          key: prev,
          readCurrentKey: async () => (await spots.get(spotId))?.imagePath,
          logSource: DELETE_LOG_SOURCE,
          what: 'image object',
        });
      }
      return true;
    });
    if (!found) {
      return NextResponse.json({ success: false, error: 'spot not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isImageBusyError(error)) return busyResponse(DELETE_LOG_SOURCE, error);
    await logger.error({ event: 'spots.image_remove_failed', error: formatError(error) });
    return NextResponse.json(
      { success: false, error: 'failed to delete spot image' },
      { status: 500 }
    );
  }
}
