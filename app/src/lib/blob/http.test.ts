import { describe, expect, it } from 'vitest';
import { blobProxyPath, blobToResponse } from './http';
import type { BlobReadStream } from './types';

function makeBlob(contentType: string | null, bytes: number[]): BlobReadStream {
  return {
    key: 'areas/a.png',
    contentType,
    size: bytes.length,
    updatedAt: null,
    etag: null,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
  };
}

describe('blobToResponse', () => {
  it('200、Content-Type、Cache-Control、本文バイトを返す', async () => {
    const res = blobToResponse(makeBlob('image/png', [1, 2, 3]), { cacheControl: 'public, max-age=60' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('X-Content-Type-Options: nosniff を付ける', () => {
    const res = blobToResponse(makeBlob('image/webp', [1]), { cacheControl: 'public, max-age=60' });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('contentType が null なら application/octet-stream', () => {
    const res = blobToResponse(makeBlob(null, []), { cacheControl: 'no-store' });
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('blobProxyPath', () => {
  it('/api/maps/ を前置する', () => {
    expect(blobProxyPath('areas/abc.png')).toBe('/api/maps/areas/abc.png');
  });

  it('版つきのキーは、/api/maps/ にそのまま続く（文字が変わらない）', () => {
    const key = 'areas/area_1/0123456789abcdef.webp';
    expect(blobProxyPath(key)).toBe(`/api/maps/${key}`);
    expect(blobProxyPath('spots/spot-1/0123456789abcdef.webp')).toBe('/api/maps/spots/spot-1/0123456789abcdef.webp');
  });

  it('先頭の / を除く', () => {
    expect(blobProxyPath('//spots/x.webp')).toBe('/api/maps/spots/x.webp');
  });

  it('encodeURI する（/ は保持）', () => {
    expect(blobProxyPath('areas/a b.png')).toBe('/api/maps/areas/a%20b.png');
  });
});
