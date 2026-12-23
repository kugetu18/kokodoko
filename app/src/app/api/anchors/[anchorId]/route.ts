/**
 * アンカーポイント単体の削除（更新の用途が無いので DELETE のみ）。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { isValidEntityId } from '@/lib/adminInput';
import { formatError } from '@/lib/chat/errors';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';

type Params = { params: Promise<{ anchorId: string }> };

export async function DELETE(_request: NextRequest, { params }: Params) {
  try {
    const { anchorId } = await params;
    const { anchorPoints } = getRepositories();
    // 保存先の ID の形でない anchorId は、読まずに「存在しない」と同じ扱いにする
    const anchor = isValidEntityId(anchorId) ? await anchorPoints.get(anchorId) : null;
    if (!anchor) {
      return NextResponse.json({ success: false, error: 'not found' }, { status: 404 });
    }
    await anchorPoints.delete(anchorId);
    return NextResponse.json({ success: true });
  } catch (error) {
    await logger.error({ event: 'anchors.delete_failed', error: formatError(error) });
    return NextResponse.json({ success: false, error: 'failed to delete anchor' }, { status: 500 });
  }
}
