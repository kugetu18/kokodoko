/**
 * エリア単体の取得 / 部分更新 / 削除。
 * 削除時はマップ画像と紐付くスポット・アンカーポイントも掃除する（画像の削除失敗は無視して続行するベストエフォート）。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import {
  badRequest,
  checkNullableString,
  INVALID_JSON_MESSAGE,
  isValidEntityId,
  MAX_FALLBACK_MESSAGE_CHARS,
  readJsonObject,
} from '@/lib/adminInput';
import { getBlobStore } from '@/lib/blob';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';
import type { SpotLabelDomain } from '@/lib/types';

type Params = { params: Promise<{ areaId: string }> };

/** エリアが無いときの応答。保存先の ID の形でない areaId も、存在しないエリアと同じ扱いにする。 */
const notFound = () => NextResponse.json({ success: false, error: 'not found' }, { status: 404 });

/** fallbackSpotId のスポットが、このエリアに無いときの文言。 */
const FALLBACK_SPOT_NOT_FOUND_MESSAGE = '指定されたスポットがこのエリアに存在しません';

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const { areaId } = await params;
    if (!isValidEntityId(areaId)) return notFound();
    const area = await getRepositories().areas.get(areaId);
    if (!area) return notFound();
    return NextResponse.json({ success: true, area });
  } catch (error) {
    await logger.error({ event: 'areas.read_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to get area' }, { status: 500 });
  }
}

const KNOWN_DOMAINS: ReadonlySet<SpotLabelDomain> = new Set([
  'shrine',
  'zoo',
  'theme-park',
]);

/**
 * エリアの部分更新（fallback 設定 2 フィールドのほか、ピン施設名ラベルの既定と施設タイプのみ対応）。
 * 本文: { fallbackMessage?, fallbackSpotId?, spotLabelDefault?, domain? }。どれも文字列か null（型は実行時に確かめる）。
 * - spotLabelDefault: ピン施設名ラベルのエリア既定。'hide' で既定非表示、'show'/null で既定表示（クリア）。
 * - domain: 施設タイプ。スポット編集のラベル入力で表示するドメインタブの切替に使う。
 *   'shrine' / 'zoo' / 'theme-park' のいずれか、または null（クリア）。未知 enum は無視扱い。
 * - キー省略は現状維持。空文字 / null は「未設定」とみなし、保存済みのフィールドを削除する
 * - fallbackSpotId のみ指定（fallbackMessage が空）はバリデーションエラー
 * - fallbackSpotId は同エリア内スポットとして存在しないとエラー
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { areaId } = await params;
    if (!isValidEntityId(areaId)) return notFound();
    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);

    // 各項目の型と長さ。1 つでも誤りがあれば何も更新しない。
    const fallbackMessage = checkNullableString(body.fallbackMessage, 'fallbackMessage', MAX_FALLBACK_MESSAGE_CHARS);
    if (!fallbackMessage.ok) return badRequest(fallbackMessage.error);
    const fallbackSpotId = checkNullableString(body.fallbackSpotId, 'fallbackSpotId');
    if (!fallbackSpotId.ok) return badRequest(fallbackSpotId.error);
    const spotLabelDefault = checkNullableString(body.spotLabelDefault, 'spotLabelDefault');
    if (!spotLabelDefault.ok) return badRequest(spotLabelDefault.error);
    const domain = checkNullableString(body.domain, 'domain');
    if (!domain.ok) return badRequest(domain.error);

    const { areas, spots } = getRepositories();
    const current = await areas.get(areaId);
    if (!current) return notFound();

    // 部分更新：body に含まれないキーは現状維持。null / 空文字は明示クリア。
    const nextFallbackMessage = normalizeOptionalString(fallbackMessage.value, current.fallbackMessage);
    const nextFallbackSpotId = normalizeOptionalString(fallbackSpotId.value, current.fallbackSpotId);
    // spotLabelDefault: キー省略=現状維持 / 'hide'=既定非表示 / それ以外('show'/null)=クリア（既定表示）
    const nextSpotLabelDefault: 'hide' | undefined =
      spotLabelDefault.value === undefined
        ? current.spotLabelDefault === 'hide'
          ? 'hide'
          : undefined
        : spotLabelDefault.value === 'hide'
        ? 'hide'
        : undefined;
    // domain: キー省略=現状維持 / null or 未知値=クリア / 既知 enum=採用
    const nextDomain: SpotLabelDomain | undefined =
      domain.value === undefined
        ? current.domain
        : typeof domain.value === 'string' && KNOWN_DOMAINS.has(domain.value as SpotLabelDomain)
        ? (domain.value as SpotLabelDomain)
        : undefined;

    // バリデーション：spotId 指定時は message 必須
    if (nextFallbackSpotId && !nextFallbackMessage) {
      return badRequest('ピンを指定する場合は文言も入力してください');
    }

    // バリデーション：spotId が同エリア内に存在するか（ID の形でない値は、読まずに「存在しない」と同じ扱い）
    if (nextFallbackSpotId) {
      const spot = isValidEntityId(nextFallbackSpotId) ? await spots.get(nextFallbackSpotId) : null;
      if (!spot || spot.areaId !== areaId) {
        return badRequest(FALLBACK_SPOT_NOT_FOUND_MESSAGE);
      }
    }

    // Repository へは「設定なら値、未設定なら null（フィールド削除）」で送る
    const updated = await areas.update(areaId, {
      fallbackMessage: nextFallbackMessage ?? null,
      fallbackSpotId: nextFallbackSpotId ?? null,
      spotLabelDefault: nextSpotLabelDefault ?? null,
      domain: nextDomain ?? null,
    });
    return NextResponse.json({ success: true, area: updated });
  } catch (error) {
    // 保存先の例外の文言（プロジェクトのパスなど）は応答に出さず、ログにだけ出す
    await logger.error({ event: 'areas.update_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to update area' }, { status: 500 });
  }
}

/**
 * リクエストボディの optional string（検査で trim 済み）を正規化:
 *   - キーが省略（undefined） → 現状維持
 *   - null / 空文字 → undefined（クリア）
 *   - それ以外 → その文字列
 */
function normalizeOptionalString(
  value: string | null | undefined,
  fallback: string | undefined
): string | undefined {
  if (value === undefined) return fallback;
  if (value === null) return undefined;
  return value.length > 0 ? value : undefined;
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  try {
    const { areaId } = await params;
    if (!isValidEntityId(areaId)) return notFound();

    const { areas } = getRepositories();
    const area = await areas.get(areaId);
    if (!area) return notFound();

    // マップ画像の削除（存在しなくてもエラーにしない。失敗しても続行するベストエフォート）
    if (area.mapImagePath) {
      try {
        await getBlobStore().delete(area.mapImagePath);
      } catch (err) {
        await logger.warn({
          event: 'areas.map_delete_failed',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 紐付くスポット・アンカーとエリア本体を一括で削除
    await areas.deleteCascade(areaId);

    return NextResponse.json({ success: true });
  } catch (error) {
    await logger.error({ event: 'areas.delete_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to delete area' }, { status: 500 });
  }
}
