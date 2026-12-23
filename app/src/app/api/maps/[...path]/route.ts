/**
 * BlobStore のオブジェクトをストリーム配信するプロキシ。
 *
 * 組織ポリシー iam.allowedPolicyMemberDomains により公開バケットを作成できないため、
 * バケットは非公開のまま、サーバーの認証情報で読み出してクライアントに配信する。
 *
 * URL 例: /api/maps/areas/abc123/0123456789abcdef.webp → キー areas/abc123/0123456789abcdef.webp
 *
 * 配信を許可するキーは、ALLOWED_PREFIXES で始まる、版つきの形（lib/image/keys.ts）のものに限る
 * （ナレッジ本文などは返さない。版つきでないキーは、保存先を見ずに 404）。
 * この許可の判定は配信側（この route）の関心事で、BlobStore は持たない。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { InvalidBlobKeyError, assertValidBlobKey, getBlobStore } from '@/lib/blob';
import { blobToResponse } from '@/lib/blob/http';
import { formatError } from '@/lib/chat/errors';
import { VERSIONED_IMAGE_CACHE_CONTROL, isVersionedImageKey } from '@/lib/image/keys';
import { logger } from '@/lib/logger';

type Params = { params: Promise<{ path: string[] }> };

const ALLOWED_PREFIXES = ['areas/', 'spots/'];

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const { path } = await params;
    if (!path || path.length === 0) {
      return NextResponse.json({ error: 'path required' }, { status: 400 });
    }

    let key: string;
    try {
      key = path.map((segment) => decodeURIComponent(segment)).join('/');
      assertValidBlobKey(key);
    } catch (error) {
      if (error instanceof InvalidBlobKeyError || error instanceof URIError) {
        return NextResponse.json({ error: 'invalid path' }, { status: 400 });
      }
      throw error;
    }

    if (!ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix)) || !isVersionedImageKey(key)) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }

    const blob = await getBlobStore().openStream(key);
    if (!blob) {
      return NextResponse.json({ error: 'not found' }, { status: 404 });
    }

    // 長いキャッシュは、保存先から読めた（ここに来た）場合だけ。404 や 500 は上で別に返しており、
    // キャッシュの指定を付けない。
    return blobToResponse(blob, { cacheControl: VERSIONED_IMAGE_CACHE_CONTROL });
  } catch (error) {
    await logger.error({ event: 'maps.proxy_failed', error: formatError(error) });
    return NextResponse.json({ error: 'internal error' }, { status: 500 });
  }
}
