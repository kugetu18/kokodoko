/**
 * アンカーポイント（QRコード設置位置）一覧 / 新規作成。
 *
 * GET  /api/anchors?areaId=xxx → 指定エリアのアンカーを返す（areaId 未指定なら全件）
 * POST /api/anchors            → 新規アンカーを作成
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { generateId } from '@/lib/id';
import { logger } from '@/lib/logger';
import type { AnchorPoint } from '@/lib/types';
import {
  AREA_NOT_FOUND_MESSAGE,
  badRequest,
  checkOptionalString,
  checkPosition,
  INVALID_JSON_MESSAGE,
  isValidEntityId,
  MAX_NAME_CHARS,
  readJsonObject,
} from '@/lib/adminInput';

export async function GET(request: NextRequest) {
  try {
    const areaId = request.nextUrl.searchParams.get('areaId');
    const anchors = await getRepositories().anchorPoints.list(areaId ? { areaId } : undefined);
    return NextResponse.json({ success: true, anchors });
  } catch (error) {
    await logger.error({ event: 'anchors.list_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to list anchors' }, { status: 500 });
  }
}

/** 本文: { areaId, label, position }（型は実行時に確かめる）。label はアンカーの名前。 */
export async function POST(request: NextRequest) {
  try {
    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);

    // 必須項目。areaId は文字列以外も「無い」と同じ扱いにする。
    const label = checkOptionalString(body.label, 'label', MAX_NAME_CHARS);
    if (!label.ok) return badRequest(label.error);
    if (typeof body.areaId !== 'string' || !body.areaId || !label.value) {
      return badRequest('areaId / label は必須です');
    }
    const areaId = body.areaId;
    const position = checkPosition(body.position);
    if (!position.ok) return badRequest(position.error);

    // 親のエリア。ID の形を確かめてから読み、無ければ作らない（どのエリアにも属さないアンカーを残さない）。
    const { areas, anchorPoints } = getRepositories();
    if (!isValidEntityId(areaId) || !(await areas.get(areaId))) {
      return badRequest(AREA_NOT_FOUND_MESSAGE);
    }

    const id = generateId('anchor');
    const anchor: AnchorPoint = {
      id,
      areaId,
      label: label.value,
      position: position.value,
      createdAt: Date.now(),
    };
    await anchorPoints.save(anchor);
    return NextResponse.json({ success: true, anchor });
  } catch (error) {
    await logger.error({ event: 'anchors.create_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to create anchor' }, { status: 500 });
  }
}
