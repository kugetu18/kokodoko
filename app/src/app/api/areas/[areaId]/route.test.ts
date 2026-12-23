import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { AnchorPoint, Area, Spot } from '@/lib/types';
import { DELETE, GET, PATCH } from './route';

const area = (id: string, extra: Partial<Area> = {}): Area => ({
  id,
  name: `エリア ${id}`,
  createdAt: 1,
  ...extra,
});

const spot = (id: string, areaId: string): Spot => ({
  id,
  areaId,
  name: `スポット ${id}`,
  labels: [],
  description: '',
  position: { x: 0.1, y: 0.2 },
  createdAt: 1,
});

const anchor = (id: string, areaId: string): AnchorPoint => ({
  id,
  areaId,
  label: `アンカー ${id}`,
  position: { x: 0.3, y: 0.4 },
  createdAt: 1,
});

function setup(seed: Parameters<typeof createMemoryRepositories>[0], blobs = createMemoryBlobStore()) {
  const repos = createMemoryRepositories(seed);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  return { repos, blobs };
}

const params = (areaId: string) => ({ params: Promise.resolve({ areaId }) });

function patch(areaId: string, body: unknown) {
  const request = new NextRequest(`http://localhost/api/areas/${areaId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  return PATCH(request, params(areaId));
}

function get(areaId: string) {
  return GET(new NextRequest(`http://localhost/api/areas/${areaId}`), params(areaId));
}

function del(areaId: string) {
  const request = new NextRequest(`http://localhost/api/areas/${areaId}`, { method: 'DELETE' });
  return DELETE(request, params(areaId));
}

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
});

describe('GET /api/areas/[areaId]', () => {
  it('存在しなければ 404', async () => {
    setup({});
    const res = await get('nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'not found' });
  });

  it('200: normalize 済みのエリアを返す（spotsRevision: 0 が付く）', async () => {
    setup({ areas: [area('a1', { fallbackMessage: '  案内  ' })] });
    const res = await get('a1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      area: { id: 'a1', name: 'エリア a1', fallbackMessage: '案内', spotsRevision: 0, createdAt: 1 },
    });
  });
});

describe('PATCH /api/areas/[areaId]', () => {
  it('存在しなければ 404', async () => {
    setup({});
    expect((await patch('nope', {})).status).toBe(404);
  });

  it('fallbackMessage と fallbackSpotId を trim して保存する', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const res = await patch('a1', { fallbackMessage: '  ご案内  ', fallbackSpotId: ' s1 ' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.area.fallbackMessage).toBe('ご案内');
    expect(json.area.fallbackSpotId).toBe('s1');
    expect(await repos.areas.get('a1')).toEqual(json.area);
  });

  it('null / 空文字 / 空白のみはフィールドを削除する（null の Patch で送る）', async () => {
    const { repos } = setup({
      areas: [
        area('a1', {
          fallbackMessage: '案内',
          fallbackSpotId: 's1',
          domain: 'zoo',
          spotLabelDefault: 'hide',
        }),
      ],
      spots: [spot('s1', 'a1')],
    });
    const update = vi.spyOn(repos.areas, 'update');

    const res = await patch('a1', {
      fallbackMessage: '   ',
      fallbackSpotId: null,
      domain: null,
      spotLabelDefault: 'show',
    });

    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith('a1', {
      fallbackMessage: null,
      fallbackSpotId: null,
      spotLabelDefault: null,
      domain: null,
    });
    const saved = await repos.areas.get('a1');
    expect(saved?.fallbackMessage).toBeUndefined();
    expect(saved?.fallbackSpotId).toBeUndefined();
    expect(saved?.domain).toBeUndefined();
    expect(saved?.spotLabelDefault).toBeUndefined();
    expect((await res.json()).area).toEqual(saved);
  });

  it('キーを省略した項目は据え置く', async () => {
    const { repos } = setup({
      areas: [
        area('a1', {
          fallbackMessage: '案内',
          fallbackSpotId: 's1',
          domain: 'shrine',
          spotLabelDefault: 'hide',
        }),
      ],
      spots: [spot('s1', 'a1')],
    });
    const res = await patch('a1', {});
    expect(res.status).toBe(200);
    expect(await repos.areas.get('a1')).toMatchObject({
      fallbackMessage: '案内',
      fallbackSpotId: 's1',
      domain: 'shrine',
      spotLabelDefault: 'hide',
    });
  });

  it('domain: 既知の値は採用し、未知の値はクリアする', async () => {
    const { repos } = setup({ areas: [area('a1')] });
    expect((await patch('a1', { domain: 'theme-park' })).status).toBe(200);
    expect((await repos.areas.get('a1'))?.domain).toBe('theme-park');
    expect((await patch('a1', { domain: 'unknown' })).status).toBe(200);
    expect((await repos.areas.get('a1'))?.domain).toBeUndefined();
  });

  it("spotLabelDefault: 'hide' で既定非表示にする", async () => {
    const { repos } = setup({ areas: [area('a1')] });
    expect((await patch('a1', { spotLabelDefault: 'hide' })).status).toBe(200);
    expect((await repos.areas.get('a1'))?.spotLabelDefault).toBe('hide');
  });

  it('fallbackSpotId だけを指定する（文言が空）と 400', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const res = await patch('a1', { fallbackSpotId: 's1' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('文言');
    expect((await repos.areas.get('a1'))?.fallbackSpotId).toBeUndefined();
  });

  it('他エリアのスポットを fallbackSpotId にすると 400（更新されない）', async () => {
    const { repos } = setup({
      areas: [area('a1'), area('a2')],
      spots: [spot('s2', 'a2')],
    });
    const res = await patch('a1', { fallbackMessage: '案内', fallbackSpotId: 's2' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('このエリアに存在しません');
    const saved = await repos.areas.get('a1');
    expect(saved?.fallbackMessage).toBeUndefined();
    expect(saved?.fallbackSpotId).toBeUndefined();
  });

  it('存在しないスポットを fallbackSpotId にすると 400', async () => {
    setup({ areas: [area('a1')] });
    const res = await patch('a1', { fallbackMessage: '案内', fallbackSpotId: 'ghost' });
    expect(res.status).toBe(400);
  });
});

describe('PATCH /api/areas/[areaId] の入力の検査', () => {
  it('本文が JSON でなければ 400（500 にしない）', async () => {
    setup({ areas: [area('a1')] });
    const request = new NextRequest('http://localhost/api/areas/a1', {
      method: 'PATCH',
      body: 'fallbackMessage=x',
      headers: { 'content-type': 'application/json' },
    });
    const res = await PATCH(request, params('a1'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
  });

  it.each([
    ['fallbackMessage が数値', { fallbackMessage: 1 }, 'fallbackMessage は文字列で指定してください'],
    ['fallbackSpotId が配列', { fallbackSpotId: ['s1'] }, 'fallbackSpotId は文字列で指定してください'],
    ['spotLabelDefault が真偽', { spotLabelDefault: true }, 'spotLabelDefault は文字列で指定してください'],
    ['domain が数値', { domain: 1 }, 'domain は文字列で指定してください'],
    ['fallbackMessage が 201 文字', { fallbackMessage: 'あ'.repeat(201) }, 'fallbackMessage は 200 文字以内にしてください'],
  ])('%s は 400 で、何も更新しない', async (_label, body, error) => {
    const { repos } = setup({ areas: [area('a1')] });
    const update = vi.spyOn(repos.areas, 'update');
    const res = await patch('a1', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error });
    expect(update).not.toHaveBeenCalled();
  });

  it('境界: fallbackMessage は 200 文字まで保存する', async () => {
    const { repos } = setup({ areas: [area('a1')] });
    expect((await patch('a1', { fallbackMessage: 'あ'.repeat(200) })).status).toBe(200);
    expect((await repos.areas.get('a1'))?.fallbackMessage).toBe('あ'.repeat(200));
  });

  it('ID の形でない fallbackSpotId は、読まずに 400（存在しないスポットと同じ文言）', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const read = vi.spyOn(repos.spots, 'get');
    const res = await patch('a1', { fallbackMessage: '案内', fallbackSpotId: 's1/../s1' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('指定されたスポットがこのエリアに存在しません');
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['a1/x', '..', 'x'.repeat(65)])('ID の形でない areaId（%j）は、読まずに 404', async (areaId) => {
    const { repos } = setup({ areas: [area('a1')] });
    const read = vi.spyOn(repos.areas, 'get');
    expect((await get(areaId)).status).toBe(404);
    expect((await patch(areaId, {})).status).toBe(404);
    expect((await del(areaId)).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it('保存先の失敗は 500 で固定の文言（例外の文言は出さず、ログにだけ出す）', async () => {
    const { repos } = setup({ areas: [area('a1')] });
    const internal = new Error('projects/secret-project/databases/(default) unavailable');
    vi.spyOn(repos.areas, 'update').mockRejectedValueOnce(internal);
    const res = await patch('a1', { fallbackMessage: '案内' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to update area' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.update_failed', error: expect.objectContaining({ message: internal.message }) }),
    ]);
  });
});

describe('DELETE /api/areas/[areaId]', () => {
  it('存在しなければ 404', async () => {
    setup({});
    expect((await del('nope')).status).toBe(404);
  });

  it('エリアと配下の spots / anchors を削除し、他エリアのデータは残す', async () => {
    const { repos } = setup({
      areas: [area('a1'), area('a2')],
      spots: [spot('s1', 'a1'), spot('s2', 'a1'), spot('s3', 'a2')],
      anchorPoints: [anchor('n1', 'a1'), anchor('n2', 'a2')],
    });
    const res = await del('a1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(await repos.areas.get('a1')).toBeNull();
    expect((await repos.spots.list()).map((s) => s.id)).toEqual(['s3']);
    expect((await repos.anchorPoints.list()).map((a) => a.id)).toEqual(['n2']);
    expect((await repos.areas.list()).map((a) => a.id)).toEqual(['a2']);
  });

  it('マップ画像も削除する（他のオブジェクトは残す）', async () => {
    const blobs = createMemoryBlobStore({
      'areas/a1.png': { body: 'map', contentType: 'image/png' },
      'areas/a2.png': { body: 'other', contentType: 'image/png' },
    });
    const { repos } = setup({ areas: [area('a1', { mapImagePath: 'areas/a1.png' })] }, blobs);
    const res = await del('a1');
    expect(res.status).toBe(200);
    expect(blobs.keys()).toEqual(['areas/a2.png']);
    expect(await repos.areas.get('a1')).toBeNull();
  });

  it('マップ画像がなければ blob.delete は呼ばない', async () => {
    const { blobs } = setup({ areas: [area('a1')] });
    const remove = vi.spyOn(blobs, 'delete');
    expect((await del('a1')).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });

  it('画像削除は best-effort: blob.delete が失敗しても DELETE は成功し、連鎖削除も行う', async () => {
    const blobs = createMemoryBlobStore({
      'areas/a1.png': { body: 'map', contentType: 'image/png' },
    });
    const { repos } = setup(
      {
        areas: [area('a1', { mapImagePath: 'areas/a1.png' })],
        spots: [spot('s1', 'a1')],
        anchorPoints: [anchor('n1', 'a1')],
      },
      blobs,
    );
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('boom'));

    const res = await del('a1');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'areas.map_delete_failed', error: 'boom' }),
    ]);
    expect(await repos.areas.get('a1')).toBeNull();
    expect(await repos.spots.list()).toEqual([]);
    expect(await repos.anchorPoints.list()).toEqual([]);
  });

  it('連鎖削除が失敗したら 500', async () => {
    const { repos } = setup({ areas: [area('a1')] });
    vi.spyOn(repos.areas, 'deleteCascade').mockRejectedValueOnce(new Error('batch failed'));
    const res = await del('a1');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to delete area' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.delete_failed', error: expect.objectContaining({ message: 'batch failed' }) }),
    ]);
  });

  it('マップ画像の削除の失敗が Error でなくても、内容を残して続行する', async () => {
    const blobs = createMemoryBlobStore({ 'areas/a1.png': { body: 'img', contentType: 'image/png' } });
    setup({ areas: [area('a1', { mapImagePath: 'areas/a1.png' })] }, blobs);
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce('raw failure');
    expect((await del('a1')).status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'areas.map_delete_failed', error: 'raw failure' }),
    ]);
  });

  it('取得の失敗は 500 で、ログに残す', async () => {
    const { repos } = setup({ areas: [area('a1')] });
    vi.spyOn(repos.areas, 'get').mockRejectedValueOnce(new Error('read failed'));
    const res = await GET(new NextRequest('http://localhost/api/areas/a1'), params('a1'));
    expect(res.status).toBe(500);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.read_failed', error: expect.objectContaining({ message: 'read failed' }) }),
    ]);
  });
});
