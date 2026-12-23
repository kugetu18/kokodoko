import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { GET } from './route';

async function call(...segments: string[]) {
  const request = new NextRequest(`http://localhost/api/maps/${segments.join('/')}`);
  return GET(request, { params: Promise.resolve({ path: segments }) });
}

afterEach(() => {
  __setBlobStoreForTest(null);
});

// 版つきのキーの版の部分（内容の SHA-256 の先頭 16 桁の形）。
const VERSION = '0123456789abcdef';

describe('GET /api/maps/[...path]', () => {
  it('200: Content-Type、Cache-Control、本文バイトを返す', async () => {
    __setBlobStoreForTest(
      createMemoryBlobStore({
        [`areas/area_1/${VERSION}.webp`]: { body: new Uint8Array([82, 73, 70, 70]), contentType: 'image/webp' },
      }),
    );
    const res = await call('areas', 'area_1', `${VERSION}.webp`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/webp');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([82, 73, 70, 70]);
  });

  it('spots/ も配信できる', async () => {
    __setBlobStoreForTest(
      createMemoryBlobStore({ [`spots/s1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' } }),
    );
    const res = await call('spots', 's1', `${VERSION}.webp`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/webp');
  });

  it('存在しないキーは 404', async () => {
    __setBlobStoreForTest(createMemoryBlobStore());
    const res = await call('areas', 'area_1', `${VERSION}.webp`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found' });
  });

  describe('Cache-Control', () => {
    it('版つきのキー（areas / spots）は 1 年・immutable', async () => {
      __setBlobStoreForTest(
        createMemoryBlobStore({
          [`areas/area_1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
          [`spots/spot-1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
        }),
      );
      for (const segments of [
        ['areas', 'area_1', `${VERSION}.webp`],
        ['spots', 'spot-1', `${VERSION}.webp`],
      ]) {
        const res = await call(...segments);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
        expect(res.headers.get('Content-Type')).toBe('image/webp');
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      }
    });

    it('版つきでないキーは、保存先に存在していても 404（拡張子が webp でも、版つきの形でなければ返さない）', async () => {
      const store = createMemoryBlobStore({
        'areas/a1.png': { body: 'x', contentType: 'image/png' },
        'spots/s1.webp': { body: 'x', contentType: 'image/webp' },
        [`areas/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
        'areas/area_1/short.webp': { body: 'x', contentType: 'image/webp' },
        [`areas/area_1/${VERSION}.png`]: { body: 'x', contentType: 'image/png' },
        [`areas/area_1/${VERSION.toUpperCase()}.webp`]: { body: 'x', contentType: 'image/webp' },
      });
      // 版つきでないキーは、保存先を開く前に弾く。
      const openStream = vi.spyOn(store, 'openStream');
      __setBlobStoreForTest(store);
      for (const segments of [
        ['areas', 'a1.png'],
        ['spots', 's1.webp'],
        ['areas', `${VERSION}.webp`],
        ['areas', 'area_1', 'short.webp'],
        ['areas', 'area_1', `${VERSION}.png`],
        ['areas', 'area_1', `${VERSION.toUpperCase()}.webp`],
      ]) {
        const res = await call(...segments);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'not found' });
        expect(res.headers.get('Cache-Control') ?? '').not.toMatch(/max-age|immutable/);
      }
      expect(openStream).not.toHaveBeenCalled();
    });

    it('版つきの形でも、保存先に無ければ 404 で、キャッシュの指定を付けない', async () => {
      __setBlobStoreForTest(createMemoryBlobStore());
      const res = await call('areas', 'area_1', `${VERSION}.webp`);
      expect(res.status).toBe(404);
      expect(res.headers.get('Cache-Control') ?? '').not.toMatch(/max-age|immutable/);
    });

    it('許可外の頭・不正なキーのエラー応答にも、長いキャッシュを付けない', async () => {
      __setBlobStoreForTest(
        createMemoryBlobStore({
          [`knowledge/area_1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
        }),
      );
      for (const segments of [
        ['knowledge', 'area_1', `${VERSION}.webp`],
        ['areas', '..', `${VERSION}.webp`],
      ]) {
        const res = await call(...segments);
        expect([400, 404]).toContain(res.status);
        expect(res.headers.get('Cache-Control') ?? '').not.toMatch(/max-age|immutable/);
      }
    });

    it('保存先が失敗したときの 500 にも、長いキャッシュを付けない', async () => {
      captureLogs();
      const store = createMemoryBlobStore();
      store.openStream = async () => {
        throw new Error('boom');
      };
      __setBlobStoreForTest(store);
      const res = await call('areas', 'area_1', `${VERSION}.webp`);
      expect(res.status).toBe(500);
      expect(res.headers.get('Cache-Control') ?? '').not.toMatch(/max-age|immutable/);
    });
  });

  it('許可外のプレフィックスは、存在していても 404', async () => {
    __setBlobStoreForTest(
      createMemoryBlobStore({
        'knowledge/a1/d1.txt': { body: 'secret', contentType: 'text/plain' },
        'knowledge-meta/d1.jsonl': { body: '{}', contentType: 'application/jsonl' },
        [`areasX/area_1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
        [`${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' },
      }),
    );
    expect((await call('knowledge', 'a1', 'd1.txt')).status).toBe(404);
    expect((await call('knowledge-meta', 'd1.jsonl')).status).toBe(404);
    expect((await call('areasX', 'area_1', `${VERSION}.webp`)).status).toBe(404);
    expect((await call(`${VERSION}.webp`)).status).toBe(404);
  });

  it('セグメントは decodeURIComponent してから結合する', async () => {
    __setBlobStoreForTest(
      createMemoryBlobStore({ [`areas/area_1/${VERSION}.webp`]: { body: 'x', contentType: 'image/webp' } }),
    );
    // %5F は _ にデコードされ、版つきのキー areas/area_1/<版>.webp になる。
    const res = await call('areas', 'area%5F1', `${VERSION}.webp`);
    expect(res.status).toBe(200);
  });

  it('不正なキーは 400（..、エンコードされた ..、空セグメント、バックスラッシュ）', async () => {
    __setBlobStoreForTest(createMemoryBlobStore());
    expect((await call('areas', '..', 'x.png')).status).toBe(400);
    expect((await call('areas', '%2e%2e', 'x.png')).status).toBe(400);
    expect((await call('areas', '', 'x.png')).status).toBe(400);
    expect((await call('areas', 'a%5Cb.png')).status).toBe(400);
    expect((await call('areas', '%00')).status).toBe(400);
  });

  it('壊れたパーセントエンコードは 400', async () => {
    __setBlobStoreForTest(createMemoryBlobStore());
    expect((await call('areas', '%E0%A4%A')).status).toBe(400);
  });

  it('パスが空なら 400', async () => {
    __setBlobStoreForTest(createMemoryBlobStore());
    expect((await call()).status).toBe(400);
  });

  it('BlobStore が失敗したら 500', async () => {
    const logs = captureLogs();
    const store = createMemoryBlobStore();
    store.openStream = async () => {
      throw new Error('boom');
    };
    __setBlobStoreForTest(store);
    const res = await call('areas', 'area_1', `${VERSION}.webp`);
    expect(res.status).toBe(500);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'maps.proxy_failed', error: expect.objectContaining({ message: 'boom' }) }),
    ]);
  });
});
