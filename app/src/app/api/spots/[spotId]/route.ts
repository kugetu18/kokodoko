/**
 * スポット単体の更新 / 削除。
 *
 * PATCH  /api/spots/[spotId] → name/labels/description/position を部分更新
 * DELETE /api/spots/[spotId] → 削除
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getBlobStore } from '@/lib/blob';
import { formatError } from '@/lib/chat/errors';
import { getRepositories, type SpotPatch } from '@/lib/data';
import { logger } from '@/lib/logger';
import { normalizeSpotUrl } from '@/lib/types';
import { incrementSpotsRevision } from '@/lib/areaRevision';
import {
  badRequest,
  checkLabels,
  checkOptionalString,
  checkPosition,
  INVALID_JSON_MESSAGE,
  isValidEntityId,
  MAX_DESCRIPTION_CHARS,
  MAX_NAME_CHARS,
  MAX_URL_CHARS,
  readJsonObject,
} from '@/lib/adminInput';

type Params = { params: Promise<{ spotId: string }> };

/** スポットが無いときの応答。保存先の ID の形でない spotId も、存在しないスポットと同じ扱いにする。 */
const notFound = () => NextResponse.json({ success: false, error: 'not found' }, { status: 404 });

/**
 * 本文: { name?, labels?, description?, url?, labelVisibility?, position? }（型は実行時に確かめる）。
 * - labels: 明示的に渡された場合はそれを採用する（空配列 = ラベルクリア）。
 * - url: 空文字を送ると url を削除（Repository への Patch では null）。未指定（キー無し）なら据え置き。
 * - labelVisibility: 'show'/'hide' は明示上書き、'inherit' はエリア既定へ戻す（フィールド削除）。
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { spotId } = await params;
    if (!isValidEntityId(spotId)) return notFound();
    const { spots } = getRepositories();
    const current = await spots.get(spotId);
    if (!current) return notFound();

    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);

    // 各項目の型と長さ。1 つでも誤りがあれば何も更新しない。
    const name = checkOptionalString(body.name, 'name', MAX_NAME_CHARS);
    if (!name.ok) return badRequest(name.error);
    // 名前は必須項目なので、空（空白だけを含む）への変更は作成と同じく 400 にする。
    if (name.value === '') return badRequest('name は必須です');
    const labels = checkLabels(body.labels);
    if (!labels.ok) return badRequest(labels.error);
    const description = checkOptionalString(body.description, 'description', MAX_DESCRIPTION_CHARS);
    if (!description.ok) return badRequest(description.error);
    const url = checkOptionalString(body.url, 'url', MAX_URL_CHARS);
    if (!url.ok) return badRequest(url.error);
    const labelVisibility = checkOptionalString(body.labelVisibility, 'labelVisibility');
    if (!labelVisibility.ok) return badRequest(labelVisibility.error);

    // Patch の規約: キー省略 = 据え置き / null = フィールド削除
    const update: SpotPatch = {};
    if (name.value !== undefined) update.name = name.value;
    // labels は任意項目（空 OK）なので、必須チェックは行わない。
    if (labels.value !== undefined) update.labels = labels.value;
    if (description.value !== undefined) update.description = description.value;
    if (url.value !== undefined) {
      // http(s) に正規化できれば保存、空文字や不正値なら削除（運用者が URL を外せる）。
      update.url = normalizeSpotUrl(url.value) ?? null;
    }
    if (labelVisibility.value !== undefined) {
      // 明示上書きは保存、それ以外（'inherit' 等）はフィールド削除＝エリア既定に従う。
      update.labelVisibility =
        labelVisibility.value === 'show' || labelVisibility.value === 'hide' ? labelVisibility.value : null;
    }
    if (body.position !== undefined) {
      const position = checkPosition(body.position);
      if (!position.ok) return badRequest(position.error);
      update.position = position.value;
    }
    // 更新項目が 1 つも無ければ 400。
    if (Object.keys(update).length === 0) return badRequest('更新項目がありません');

    const updated = await spots.update(spotId, update);
    await incrementSpotsRevision(updated.areaId);
    return NextResponse.json({ success: true, spot: updated });
  } catch (error) {
    await logger.error({ event: 'spots.update_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to update spot' }, { status: 500 });
  }
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  try {
    const { spotId } = await params;
    if (!isValidEntityId(spotId)) return notFound();
    const { spots } = getRepositories();
    const spot = await spots.get(spotId);
    if (!spot) return notFound();
    // url は spot レコードのフィールドなので削除で自動消滅。
    // 画像は別管理のオブジェクトなので、孤児を残さないよう明示削除する
    // （失敗してもスポット削除自体は成功扱い＝best-effort）。
    const imagePath = spot.imagePath;
    const areaId = spot.areaId;
    await spots.delete(spotId);
    if (imagePath) {
      try {
        await getBlobStore().delete(imagePath);
      } catch (err) {
        await logger.warn({
          event: 'spots.image_delete_failed',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await incrementSpotsRevision(areaId);
    return NextResponse.json({ success: true });
  } catch (error) {
    await logger.error({ event: 'spots.delete_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to delete spot' }, { status: 500 });
  }
}
