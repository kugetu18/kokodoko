/**
 * スポット一覧 / 新規作成。
 *
 * GET  /api/spots?areaId=xxx → 指定エリアのスポットを返す（areaId 未指定なら全件）
 * POST /api/spots            → 新規スポットを作成
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { generateId } from '@/lib/id';
import { logger } from '@/lib/logger';
import { normalizeSpotUrl, type Spot } from '@/lib/types';
import { incrementSpotsRevision } from '@/lib/areaRevision';
import {
  AREA_NOT_FOUND_MESSAGE,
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

export async function GET(request: NextRequest) {
  try {
    const areaId = request.nextUrl.searchParams.get('areaId');
    const spots = await getRepositories().spots.list(areaId ? { areaId } : undefined);
    return NextResponse.json({ success: true, spots });
  } catch (error) {
    await logger.error({ event: 'spots.list_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to list spots' }, { status: 500 });
  }
}

/**
 * 本文: { areaId, name, labels?, description?, url?, labelVisibility?, position }（型は実行時に確かめる）。
 * - url: 公式ページ等の外部リンク（任意）。http(s) 以外は normalizeSpotUrl で弾く。
 *   画像は spotId 確定後に別ルート（/api/spots/[spotId]/image）でアタッチするためここでは扱わない。
 * - labelVisibility: ピン施設名ラベルの個別設定（'show'/'hide' のみ永続化。未指定/'inherit' はエリア既定に従う）
 */
export async function POST(request: NextRequest) {
  try {
    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);

    // 必須項目。areaId は文字列以外も「無い」と同じ扱いにする。
    const name = checkOptionalString(body.name, 'name', MAX_NAME_CHARS);
    if (!name.ok) return badRequest(name.error);
    if (typeof body.areaId !== 'string' || !body.areaId || !name.value) {
      return badRequest('areaId / name は必須です');
    }
    const areaId = body.areaId;

    // 任意項目の型と長さ。labels は空でも保存でき、チャット検索の 1 段目（ラベルでのスポット絞り込み）で
    // 拾われないだけなので、必須チェックは行わない。
    const description = checkOptionalString(body.description, 'description', MAX_DESCRIPTION_CHARS);
    if (!description.ok) return badRequest(description.error);
    const labels = checkLabels(body.labels);
    if (!labels.ok) return badRequest(labels.error);
    const rawUrl = checkOptionalString(body.url, 'url', MAX_URL_CHARS);
    if (!rawUrl.ok) return badRequest(rawUrl.error);
    const rawVisibility = checkOptionalString(body.labelVisibility, 'labelVisibility');
    if (!rawVisibility.ok) return badRequest(rawVisibility.error);
    const position = checkPosition(body.position);
    if (!position.ok) return badRequest(position.error);

    // 親のエリア。ID の形を確かめてから読み、無ければ作らない（どのエリアにも属さないスポットを残さない）。
    if (!isValidEntityId(areaId) || !(await getRepositories().areas.get(areaId))) {
      return badRequest(AREA_NOT_FOUND_MESSAGE);
    }

    // 任意の外部リンク。http(s) でなければ undefined（＝フィールド自体を保存しない）。
    const url = normalizeSpotUrl(rawUrl.value);
    // 明示上書きのみ保存。'inherit'/未指定はフィールド自体を持たせない（エリア既定に従う）。
    const labelVisibility =
      rawVisibility.value === 'show' || rawVisibility.value === 'hide' ? rawVisibility.value : undefined;

    const id = generateId('spot');
    const spot: Spot = {
      id,
      areaId,
      name: name.value,
      labels: labels.value ?? [],
      description: description.value ?? '',
      ...(url ? { url } : {}),
      ...(labelVisibility ? { labelVisibility } : {}),
      position: position.value,
      createdAt: Date.now(),
    };
    await getRepositories().spots.save(spot);
    await incrementSpotsRevision(spot.areaId);
    return NextResponse.json({ success: true, spot });
  } catch (error) {
    await logger.error({ event: 'spots.create_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to create spot' }, { status: 500 });
  }
}
