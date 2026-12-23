/**
 * エリア一覧取得 / 新規作成。
 *
 * GET  /api/areas      → 全エリアを作成順に返す
 * POST /api/areas      → 新規エリアを作成（マップ画像は別途 /api/areas/[areaId]/map で UP）
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { generateId } from '@/lib/id';
import { logger } from '@/lib/logger';
import type { Area, SpotLabelDomain } from '@/lib/types';
import {
  badRequest,
  checkOptionalString,
  INVALID_JSON_MESSAGE,
  MAX_NAME_CHARS,
  readJsonObject,
} from '@/lib/adminInput';

export async function GET() {
  try {
    const areas = await getRepositories().areas.list();
    return NextResponse.json({ success: true, areas });
  } catch (error) {
    await logger.error({ event: 'areas.list_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to list areas' }, { status: 500 });
  }
}

const KNOWN_DOMAINS: ReadonlySet<SpotLabelDomain> = new Set([
  'shrine',
  'zoo',
  'theme-park',
]);

function normalizeDomainInput(value: unknown): SpotLabelDomain | undefined {
  return typeof value === 'string' && KNOWN_DOMAINS.has(value as SpotLabelDomain)
    ? (value as SpotLabelDomain)
    : undefined;
}

/**
 * 本文: { name, domain? }（型は実行時に確かめる）。
 * domain は施設タイプ。任意。管理画面のドメインタブフィルタに使う。
 * 既知 enum（'shrine' / 'zoo' / 'theme-park'）以外の文字列は無視する。
 */
export async function POST(request: NextRequest) {
  try {
    const body = await readJsonObject(request);
    if (!body) return badRequest(INVALID_JSON_MESSAGE);
    const checkedName = checkOptionalString(body.name, 'name', MAX_NAME_CHARS);
    if (!checkedName.ok) return badRequest(checkedName.error);
    const name = checkedName.value;
    if (!name) return badRequest('name は必須です');
    const rawDomain = checkOptionalString(body.domain, 'domain');
    if (!rawDomain.ok) return badRequest(rawDomain.error);

    const domain = normalizeDomainInput(rawDomain.value);
    const id = generateId('area');
    const area: Area = {
      id,
      name,
      ...(domain ? { domain } : {}),
      createdAt: Date.now(),
    };
    await getRepositories().areas.save(area);
    return NextResponse.json({ success: true, area });
  } catch (error) {
    await logger.error({ event: 'areas.create_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to create area' }, { status: 500 });
  }
}
