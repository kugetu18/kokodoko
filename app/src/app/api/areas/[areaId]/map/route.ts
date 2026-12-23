/**
 * エリアのマップ画像アップロード（multipart/form-data）。
 *
 * フォームフィールド:
 *   file: マップ画像（PNG / JPEG / WebP）
 *
 * 縦横比は、サーバーで変換した後の実寸（向きを直し、縮めた後の幅÷高さ）から計算して保存する。
 *
 * 受け取った画像はサーバーで WebP に変換し、版つきのキー（areas/<エリアの ID>/<内容のハッシュ>.webp）に保存する。
 * 合否はファイルの中身で決める（申告の MIME と大きさの確認は、明らかに対象外のものを早く弾くためだけに行う）。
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
  isImageBusyError,
  replaceStoredImage,
  withImageTargetLock,
} from '@/lib/image/upload';
import { logger } from '@/lib/logger';

type Params = { params: Promise<{ areaId: string }> };

const ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
/** 本文（multipart）全体の申告の大きさの上限。ファイルの上限に、区切りや項目名の分の余裕（1 MB）を足す。 */
const MAX_REQUEST_BYTES = MAX_BYTES + 1024 * 1024;
/** 大きさの上限を超えたときの文言。 */
const TOO_LARGE_MESSAGE = `ファイルサイズは ${MAX_BYTES / 1024 / 1024}MB 以下にしてください`;
const LOG_SOURCE = 'areas:[id]:map:POST';

/** 警告のログに載せる、失敗の文言。 */
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { areaId } = await params;

    // 保存先のキーを作れない形の ID は、存在しないエリアと同じ扱いにする
    if (!isValidImageOwnerId(areaId)) {
      return NextResponse.json({ success: false, error: 'area not found' }, { status: 404 });
    }
    // 申告の大きさが上限を大きく超える要求は、本文を読み込む前に断る（申告が無い・偽りの場合は、読み込んだ後の検査で弾く）
    if (declaredBodyExceeds(request, MAX_REQUEST_BYTES)) {
      return NextResponse.json({ success: false, error: TOO_LARGE_MESSAGE }, { status: 413 });
    }
    const { areas } = getRepositories();
    const area = await areas.get(areaId);
    if (!area) {
      return NextResponse.json({ success: false, error: 'area not found' }, { status: 404 });
    }

    // multipart として読めない本文（JSON・壊れた区切り・途中で切れた本文など）は、入力の誤りとして 400 にする。
    // 例外にするのは読み取りだけで、この後の変換や保存の失敗は今までどおり 500 にする
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (error) {
      await logger.warn({ event: 'areas.map_invalid_body', error: messageOf(error) });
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
    const converted = await convertForUpload(new Uint8Array(await file.arrayBuffer()), 'map', LOG_SOURCE);
    if (!converted.ok) {
      return NextResponse.json({ success: false, error: converted.error }, { status: converted.status });
    }
    const { image } = converted;
    const objectPath = versionedImageKey('area', areaId, image.bytes);

    // 同じエリアのマップへの処理は 1 件ずつ。順番が来たら記録を読み直し、その値を「前の画像」として使う
    // （変換の前に読んだ値は、待っている間に別の登録で変わっているかもしれないため）。
    // 保存 → 記録の更新 → 古い画像の削除。縦横比は変換した後の実寸から計算する
    const readCurrentKey = async () => (await areas.get(areaId))?.mapImagePath;
    const updated = await withImageTargetLock(`area-map:${areaId}`, async () => {
      const current = await areas.get(areaId);
      if (!current) return null;
      return replaceStoredImage({
        blobs: getBlobStore(),
        key: objectPath,
        image,
        previousKey: current.mapImagePath,
        readCurrentKey,
        commit: () =>
          areas.update(areaId, {
            mapImagePath: objectPath,
            mapAspectRatio: image.width / image.height,
          }),
        logSource: LOG_SOURCE,
      });
    });
    // 変換している間にエリアが消された
    if (!updated) {
      return NextResponse.json({ success: false, error: 'area not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, area: updated });
  } catch (error) {
    if (isImageBusyError(error)) {
      await logger.warn({ event: 'areas.map_busy', error: messageOf(error) });
      return NextResponse.json({ success: false, error: IMAGE_BUSY_MESSAGE }, { status: 503 });
    }
    await logger.error({ event: 'areas.map_upload_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to upload map image' }, { status: 500 });
  }
}
