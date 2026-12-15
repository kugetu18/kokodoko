/**
 * BlobStore の読み出し結果を HTTP で配信するための純関数。
 * Next には依存せず、標準の Response を返す。
 */
import type { BlobReadStream } from './types';

export function blobToResponse(blob: BlobReadStream, options: { cacheControl: string }): Response {
  return new Response(blob.body, {
    status: 200,
    headers: {
      'Content-Type': blob.contentType ?? 'application/octet-stream',
      'Cache-Control': options.cacheControl,
      // 保存した Content-Type のとおりに扱わせ、ブラウザーが中身から別の種類と推測しないようにする
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * 配信 URL の組み立て。キー（'areas/xxx/<版>.webp' など）から '/api/maps/...' を作る。
 * 先頭の '/' を除き、encodeURI する。サーバー専用の依存を持たないので、画面の部品からも使える。
 */
export function blobProxyPath(key: string): string {
  const normalized = key.replace(/^\/+/, '');
  return `/api/maps/${encodeURI(normalized)}`;
}
