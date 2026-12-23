import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setBlobStoreForTest } from '@/lib/blob';
import { createMemoryBlobStore } from '@/lib/blob/memory';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { Area, Spot } from '@/lib/types';
import { DELETE, PATCH } from './route';

const area = (id: string, extra: Partial<Area> = {}): Area => ({
  id,
  name: `エリア ${id}`,
  createdAt: 1,
  ...extra,
});

const spot = (id: string, areaId: string, extra: Partial<Spot> = {}): Spot => ({
  id,
  areaId,
  name: `スポット ${id}`,
  labels: [],
  description: '',
  position: { x: 0.1, y: 0.2 },
  createdAt: 1,
  ...extra,
});

function setup(seed: Parameters<typeof createMemoryRepositories>[0], blobs = createMemoryBlobStore()) {
  const repos = createMemoryRepositories(seed);
  __setRepositoriesForTest(repos);
  __setBlobStoreForTest(blobs);
  return { repos, blobs };
}

const params = (spotId: string) => ({ params: Promise.resolve({ spotId }) });

function patch(spotId: string, body: unknown) {
  const request = new NextRequest(`http://localhost/api/spots/${spotId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  return PATCH(request, params(spotId));
}

function del(spotId: string) {
  const request = new NextRequest(`http://localhost/api/spots/${spotId}`, { method: 'DELETE' });
  return DELETE(request, params(spotId));
}

const revisionOf = async (repos: ReturnType<typeof createMemoryRepositories>, areaId: string) =>
  (await repos.areas.get(areaId))?.spotsRevision;

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setBlobStoreForTest(null);
});

describe('PATCH /api/spots/[spotId]', () => {
  it('存在しなければ 404', async () => {
    setup({});
    const res = await patch('nope', { name: 'x' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'not found' });
  });

  it('更新項目がなければ 400（revision は増えない）', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const res = await patch('s1', {});
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('更新項目がありません');
    expect(await revisionOf(repos, 'a1')).toBe(0);
  });

  it('name / description を trim して保存し、normalize 済みのスポットを返す', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const res = await patch('s1', { name: '  新しい名前 ', description: ' 説明 ' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.spot).toMatchObject({ id: 's1', name: '新しい名前', description: '説明' });
    expect(await repos.spots.get('s1')).toEqual(json.spot);
  });

  describe('labels', () => {
    it('trim → 空除外 → 重複除去（登場順）で保存する', async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { labels: ['old'] })],
      });
      const res = await patch('s1', { labels: [' 授乳室 ', '授乳室', '', 'トイレ'] });
      expect(res.status).toBe(200);
      expect((await repos.spots.get('s1'))?.labels).toEqual(['授乳室', 'トイレ']);
    });

    it('空配列でラベルをクリアできる', async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { labels: ['x'] })],
      });
      expect((await patch('s1', { labels: [] })).status).toBe(200);
      expect((await repos.spots.get('s1'))?.labels).toEqual([]);
    });

    it('旧 categories / tags だけが来ても、labels には反映せず更新項目なしの 400 にする', async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1', { labels: ['keep'] })] });
      const res = await patch('s1', { categories: ['施設'], tags: ['屋内', '施設'] });
      expect(res.status).toBe(400);
      expect((await repos.spots.get('s1'))?.labels).toEqual(['keep']);
    });

    it('labels と一緒に旧 categories / tags が来ても、labels だけを保存する', async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      const update = vi.spyOn(repos.spots, 'update');
      const res = await patch('s1', { labels: ['a'], categories: ['施設'], tags: ['屋内'] });
      expect(res.status).toBe(200);
      expect(update).toHaveBeenCalledWith('s1', { labels: ['a'] });
    });

    it('labels を触らない更新では labels を渡さない', async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      const update = vi.spyOn(repos.spots, 'update');
      await patch('s1', { name: 'x' });
      expect(update).toHaveBeenCalledWith('s1', { name: 'x' });
    });
  });

  describe('url', () => {
    it('http(s) の URL は保存する', async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      expect((await patch('s1', { url: ' https://example.com/x ' })).status).toBe(200);
      expect((await repos.spots.get('s1'))?.url).toBe('https://example.com/x');
    });

    it('空文字を送ると url を削除する', async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { url: 'https://example.com' })],
      });
      const update = vi.spyOn(repos.spots, 'update');
      const res = await patch('s1', { url: '' });
      expect(res.status).toBe(200);
      expect(update).toHaveBeenCalledWith('s1', { url: null });
      expect((await repos.spots.get('s1'))?.url).toBeUndefined();
      expect((await res.json()).spot.url).toBeUndefined();
    });

    it('http(s) 以外の値も削除扱いにする', async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { url: 'https://example.com' })],
      });
      expect((await patch('s1', { url: 'javascript:alert(1)' })).status).toBe(200);
      expect((await repos.spots.get('s1'))?.url).toBeUndefined();
    });

    it('キーを省略したら据え置く', async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { url: 'https://example.com' })],
      });
      await patch('s1', { name: 'x' });
      expect((await repos.spots.get('s1'))?.url).toBe('https://example.com');
    });
  });

  describe('labelVisibility', () => {
    it("'show' / 'hide' は明示上書きとして保存する", async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      await patch('s1', { labelVisibility: 'hide' });
      expect((await repos.spots.get('s1'))?.labelVisibility).toBe('hide');
      await patch('s1', { labelVisibility: 'show' });
      expect((await repos.spots.get('s1'))?.labelVisibility).toBe('show');
    });

    it("'inherit' はフィールドを削除してエリア既定に戻す", async () => {
      const { repos } = setup({
        areas: [area('a1')],
        spots: [spot('s1', 'a1', { labelVisibility: 'hide' })],
      });
      const update = vi.spyOn(repos.spots, 'update');
      const res = await patch('s1', { labelVisibility: 'inherit' });
      expect(res.status).toBe(200);
      expect(update).toHaveBeenCalledWith('s1', { labelVisibility: null });
      expect((await repos.spots.get('s1'))?.labelVisibility).toBeUndefined();
    });
  });

  describe('position', () => {
    it('範囲内（境界を含む）なら保存する', async () => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      expect((await patch('s1', { position: { x: 0, y: 1 } })).status).toBe(200);
      expect((await repos.spots.get('s1'))?.position).toEqual({ x: 0, y: 1 });
    });

    it.each([
      ['x が 1 超', { x: 1.01, y: 0.5 }],
      ['x が負', { x: -0.1, y: 0.5 }],
      ['y が 1 超', { x: 0.5, y: 2 }],
      ['y が負', { x: 0.5, y: -1 }],
      ['数値でない', { x: 'abc', y: 0.5 }],
      ['無限大に解釈される文字列', { x: '1e999', y: 0.5 }],
    ])('範囲外（%s）は 400 で、何も更新しない', async (_label, position) => {
      const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
      const res = await patch('s1', { name: '変更', position });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('0.0〜1.0');
      expect((await repos.spots.get('s1'))?.name).toBe('スポット s1');
      expect(await revisionOf(repos, 'a1')).toBe(0);
    });
  });

  describe('spotsRevision', () => {
    it('更新に成功するたびにエリアの revision を +1 する', async () => {
      const { repos } = setup({
        areas: [area('a1', { spotsRevision: 3 }), area('a2', { spotsRevision: 7 })],
        spots: [spot('s1', 'a1')],
      });
      await patch('s1', { name: 'x' });
      expect(await revisionOf(repos, 'a1')).toBe(4);
      await patch('s1', { name: 'y' });
      expect(await revisionOf(repos, 'a1')).toBe(5);
      expect(await revisionOf(repos, 'a2')).toBe(7);
    });

    it('エリアが存在しなくても更新は成功する（revision の失敗は握りつぶす）', async () => {
      setup({ spots: [spot('s1', 'ghost-area')] });
      const res = await patch('s1', { name: 'x' });
      expect(res.status).toBe(200);
      expect(logs).toEqual([
        expect.objectContaining({ severity: 'WARNING', event: 'area.revision_increment_failed', areaId: 'ghost-area' }),
      ]);
    });
  });

  it('保存に失敗したら 500', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    vi.spyOn(repos.spots, 'update').mockRejectedValueOnce(new Error('boom'));
    const res = await patch('s1', { name: 'x' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'failed to update spot' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.update_failed', error: expect.objectContaining({ message: 'boom' }) }),
    ]);
  });
});

describe('PATCH /api/spots/[spotId] の入力の検査', () => {
  // 本文を文字列のまま送る（JSON でない本文の試験に使う）
  function patchRaw(spotId: string, body: string) {
    const request = new NextRequest(`http://localhost/api/spots/${spotId}`, {
      method: 'PATCH',
      body,
      headers: { 'content-type': 'application/json' },
    });
    return PATCH(request, params(spotId));
  }

  it('本文が JSON でなければ 400（500 にしない）', async () => {
    setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const res = await patchRaw('s1', '{oops');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
  });

  it.each([
    ['name が文字列でない', { name: 1 }, 'name は文字列で指定してください'],
    ['description が null', { description: null }, 'description は文字列で指定してください'],
    ['url が数値', { url: 1 }, 'url は文字列で指定してください'],
    ['labelVisibility が真偽', { labelVisibility: false }, 'labelVisibility は文字列で指定してください'],
    ['labels に文字列でない要素', { labels: ['a', null] }, 'labels は文字列の配列で指定してください'],
    ['name が空文字', { name: '' }, 'name は必須です'],
    ['name が空白だけ', { name: '   ' }, 'name は必須です'],
    ['name が 101 文字', { name: 'あ'.repeat(101) }, 'name は 100 文字以内にしてください'],
    ['description が 2,001 文字', { description: 'あ'.repeat(2001) }, 'description は 2,000 文字以内にしてください'],
    ['ラベルが 31 文字', { labels: ['x'.repeat(31)] }, 'ラベルは 1 個 30 文字以内にしてください'],
    ['url が 2,001 文字', { url: `https://e.com/${'a'.repeat(2001 - 14)}` }, 'url は 2,000 文字以内にしてください'],
    ['ラベルが 21 個', { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }, 'ラベルは 20 個までにしてください'],
    ['position の x が null', { position: { x: null, y: 0.5 } }, 'position は 0.0〜1.0 の正規化座標です'],
  ])('%s は 400 で、何も更新しない', async (_label, body, error) => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const update = vi.spyOn(repos.spots, 'update');
    const res = await patch('s1', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error });
    expect(update).not.toHaveBeenCalled();
    expect(await revisionOf(repos, 'a1')).toBe(0);
  });

  it('上限ちょうど（name 100 文字・description 2,000 文字・ラベル 30 文字 × 20 個）は保存する', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const labels = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(30, 'x'));
    const res = await patch('s1', { name: 'あ'.repeat(100), description: 'い'.repeat(2000), labels });
    expect(res.status).toBe(200);
    expect(await repos.spots.get('s1')).toMatchObject({ name: 'あ'.repeat(100), labels });
  });

  it('境界: url は 2,000 文字まで保存する', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const url = `https://e.com/${'a'.repeat(2000 - 14)}`;
    expect((await patch('s1', { url })).status).toBe(200);
    expect((await repos.spots.get('s1'))?.url).toBe(url);
  });

  it('管理画面の編集の保存と同じ本文（url 空文字・inherit・位置つき）は受け付ける', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1', { url: 'https://example.com' })] });
    const res = await patch('s1', {
      name: ' 売店 ',
      labels: ['トイレ'],
      description: '',
      url: '',
      labelVisibility: 'inherit',
      position: { x: 0.4, y: 0.6 },
    });
    expect(res.status).toBe(200);
    expect(await repos.spots.get('s1')).toMatchObject({ name: '売店', labels: ['トイレ'], position: { x: 0.4, y: 0.6 } });
    expect((await repos.spots.get('s1'))?.url).toBeUndefined();
  });

  it.each(['s1/x', '..', 'x'.repeat(65)])('ID の形でない spotId（%j）は、読まずに 404', async (spotId) => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const read = vi.spyOn(repos.spots, 'get');
    expect((await patch(spotId, { name: 'x' })).status).toBe(404);
    expect((await del(spotId)).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it('保存先の失敗の 500 には、内部の文言を出さない', async () => {
    const { repos } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    vi.spyOn(repos.spots, 'update').mockRejectedValueOnce(new Error('projects/secret-project unavailable'));
    const res = await patch('s1', { name: 'x' });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret-project');
  });
});

describe('DELETE /api/spots/[spotId]', () => {
  it('存在しなければ 404', async () => {
    setup({});
    expect((await del('nope')).status).toBe(404);
  });

  it('スポットと画像を削除し、revision を +1 する', async () => {
    const blobs = createMemoryBlobStore({
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
      'spots/s2.png': { body: 'other', contentType: 'image/png' },
    });
    const { repos } = setup(
      {
        areas: [area('a1', { spotsRevision: 1 })],
        spots: [spot('s1', 'a1', { imagePath: 'spots/s1.png' }), spot('s2', 'a1')],
      },
      blobs,
    );
    const res = await del('s1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(await repos.spots.get('s1')).toBeNull();
    expect(await repos.spots.get('s2')).not.toBeNull();
    expect(blobs.keys()).toEqual(['spots/s2.png']);
    expect(await revisionOf(repos, 'a1')).toBe(2);
  });

  it('画像がなければ blob.delete は呼ばない', async () => {
    const { blobs } = setup({ areas: [area('a1')], spots: [spot('s1', 'a1')] });
    const remove = vi.spyOn(blobs, 'delete');
    expect((await del('s1')).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });

  it('画像削除は best-effort: blob.delete が失敗してもスポット削除は成功し、revision も増える', async () => {
    const blobs = createMemoryBlobStore({
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    const { repos } = setup(
      { areas: [area('a1')], spots: [spot('s1', 'a1', { imagePath: 'spots/s1.png' })] },
      blobs,
    );
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce(new Error('boom'));
    const res = await del('s1');
    expect(res.status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_delete_failed', error: 'boom' }),
    ]);
    expect(await repos.spots.get('s1')).toBeNull();
    expect(await revisionOf(repos, 'a1')).toBe(1);
  });

  it('画像の削除の失敗が Error でなくても、内容を残して成功にする', async () => {
    const blobs = createMemoryBlobStore({
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    setup({ areas: [area('a1')], spots: [spot('s1', 'a1', { imagePath: 'spots/s1.png' })] }, blobs);
    vi.spyOn(blobs, 'delete').mockRejectedValueOnce('raw failure');
    expect((await del('s1')).status).toBe(200);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'WARNING', event: 'spots.image_delete_failed', error: 'raw failure' }),
    ]);
  });

  it('スポットの削除に失敗したら 500（画像は消さない）', async () => {
    const blobs = createMemoryBlobStore({
      'spots/s1.png': { body: 'img', contentType: 'image/png' },
    });
    const { repos } = setup(
      { areas: [area('a1')], spots: [spot('s1', 'a1', { imagePath: 'spots/s1.png' })] },
      blobs,
    );
    vi.spyOn(repos.spots, 'delete').mockRejectedValueOnce(new Error('boom'));
    const res = await del('s1');
    expect(res.status).toBe(500);
    expect(blobs.keys()).toEqual(['spots/s1.png']);
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.delete_failed', error: expect.objectContaining({ message: 'boom' }) }),
    ]);
  });
});
