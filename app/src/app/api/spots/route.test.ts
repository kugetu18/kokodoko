import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { Spot } from '@/lib/types';
import { GET, POST } from './route';

/** 保存先の SDK の例外に相当する文言（応答に出してはいけない）。 */
const INTERNAL = 'firestore: projects/secret-project/databases/(default) unavailable';

// POST /api/spots に JSON を送る。
function post(body: unknown) {
  return postRaw(JSON.stringify(body));
}

// POST /api/spots に本文を文字列のまま送る（JSON でない本文の試験に使う）。
function postRaw(body: string) {
  return POST(
    new NextRequest('http://localhost/api/spots', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function get(query = '') {
  return GET(new NextRequest(`http://localhost/api/spots${query}`));
}

const spot = (id: string, areaId: string, createdAt = 1): Spot => ({
  id,
  areaId,
  name: `スポット ${id}`,
  labels: [],
  description: '',
  position: { x: 0.1, y: 0.2 },
  createdAt,
});

const base = { areaId: 'a1', name: 'スポット', position: { x: 0.1, y: 0.2 } };

let repos: ReturnType<typeof createMemoryRepositories>;

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  // 試験ごとにエリア a1・a2 を持つメモリの保存先を使う。
  repos = createMemoryRepositories({
    areas: [
      { id: 'a1', name: 'エリア', createdAt: 1 },
      { id: 'a2', name: 'エリア 2', createdAt: 2 },
    ],
  });
  __setRepositoriesForTest(repos);
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
});

describe('GET /api/spots', () => {
  it('areaId を指定するとそのエリアのスポットだけを返す', async () => {
    await repos.spots.save(spot('s1', 'a1'));
    await repos.spots.save(spot('s2', 'a2'));
    const res = await get('?areaId=a1');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.spots.map((s: Spot) => s.id)).toEqual(['s1']);
  });

  it('areaId を指定しなければ全件を返す', async () => {
    await repos.spots.save(spot('s1', 'a1'));
    await repos.spots.save(spot('s2', 'a2', 2));
    const json = await (await get()).json();
    expect(json.spots.map((s: Spot) => s.id).sort()).toEqual(['s1', 's2']);
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.spots, 'list').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await get('?areaId=a1');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to list spots' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.list_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});

describe('POST /api/spots', () => {
  it('作成したスポットを返して保存し、エリアの spotsRevision を +1 する', async () => {
    const res = await post({
      ...base,
      name: '  売店 ',
      description: ' 2 階 ',
      url: ' https://example.com/shop ',
      labelVisibility: 'hide',
    });
    expect(res.status).toBe(200);
    const { success, spot: saved } = await res.json();
    expect(success).toBe(true);
    expect(saved.id).toMatch(/^spot_/);
    expect(saved).toMatchObject({
      areaId: 'a1',
      name: '売店',
      description: '2 階',
      labels: [],
      url: 'https://example.com/shop',
      labelVisibility: 'hide',
      position: { x: 0.1, y: 0.2 },
    });
    expect(await repos.spots.get(saved.id)).toEqual(saved);
    expect((await repos.areas.get('a1'))?.spotsRevision).toBe(1);
  });

  it("管理画面が送る形（url が空文字、labelVisibility が 'inherit'）は受け付け、どちらも保存しない", async () => {
    const res = await post({ ...base, labels: [], description: '', url: '', labelVisibility: 'inherit' });
    expect(res.status).toBe(200);
    const { spot: saved } = await res.json();
    expect(saved).not.toHaveProperty('url');
    expect(saved).not.toHaveProperty('labelVisibility');
    expect(saved.description).toBe('');
  });

  it('http(s) でない url は保存しない', async () => {
    const { spot: saved } = await (await post({ ...base, url: 'javascript:alert(1)' })).json();
    expect(saved).not.toHaveProperty('url');
  });

  describe('labels', () => {
    it('trim → 空除外 → 重複除去（登場順）で保存する', async () => {
      const res = await post({ ...base, labels: [' 授乳室 ', '授乳室', '', 'トイレ'] });
      expect(res.status).toBe(200);
      expect((await res.json()).spot.labels).toEqual(['授乳室', 'トイレ']);
    });

    it('labels と一緒に旧 categories / tags が来ても、labels だけを保存する', async () => {
      const res = await post({ ...base, labels: ['a'], categories: ['施設'], tags: ['屋内'] });
      expect(res.status).toBe(200);
      const { spot } = await res.json();
      expect(spot.labels).toEqual(['a']);
      expect(spot).not.toHaveProperty('categories');
      expect(spot).not.toHaveProperty('tags');
    });

    it('旧 categories / tags だけが来たら、labels は空になる', async () => {
      const res = await post({ ...base, categories: ['施設'], tags: ['屋内'] });
      expect(res.status).toBe(200);
      expect((await res.json()).spot.labels).toEqual([]);
    });
  });

  describe('入力の誤りは 400 で、何も保存しない', () => {
    it.each([
      ['areaId が無い', { name: 'x', position: { x: 0, y: 0 } }, 'areaId / name は必須です'],
      ['name が無い', { areaId: 'a1', position: { x: 0, y: 0 } }, 'areaId / name は必須です'],
      ['name が空白だけ', { ...base, name: '   ' }, 'areaId / name は必須です'],
      ['areaId が文字列でない', { ...base, areaId: 1 }, 'areaId / name は必須です'],
      ['name が文字列でない', { ...base, name: 1 }, 'name は文字列で指定してください'],
      ['description が文字列でない', { ...base, description: ['x'] }, 'description は文字列で指定してください'],
      ['url が文字列でない', { ...base, url: 1 }, 'url は文字列で指定してください'],
      ['labelVisibility が文字列でない', { ...base, labelVisibility: true }, 'labelVisibility は文字列で指定してください'],
      ['labels が配列でない', { ...base, labels: 'a' }, 'labels は文字列の配列で指定してください'],
      ['labels に文字列でない要素', { ...base, labels: ['a', 1] }, 'labels は文字列の配列で指定してください'],
      ['position が無い', { areaId: 'a1', name: 'x' }, 'position は 0.0〜1.0 の正規化座標です'],
      ['x が 1 超', { ...base, position: { x: 1.01, y: 0.5 } }, 'position は 0.0〜1.0 の正規化座標です'],
      ['x が負', { ...base, position: { x: -0.1, y: 0.5 } }, 'position は 0.0〜1.0 の正規化座標です'],
      ['y が数字の文字列', { ...base, position: { x: 0.5, y: '0.5' } }, 'position は 0.0〜1.0 の正規化座標です'],
      ['y が null', { ...base, position: { x: 0.5, y: null } }, 'position は 0.0〜1.0 の正規化座標です'],
    ])('%s', async (_label, body, error) => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error });
      expect(await repos.spots.list()).toEqual([]);
    });

    it('本文が JSON でない', async () => {
      const res = await postRaw('{not json');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
    });

    it('本文が JSON の配列', async () => {
      expect((await postRaw('[1]')).status).toBe(400);
    });
  });

  describe('親のエリア', () => {
    it('存在しないエリアは 400 で、何も保存しない', async () => {
      const res = await post({ ...base, areaId: 'ghost' });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '指定されたエリアが存在しません' });
      expect(await repos.spots.list()).toEqual([]);
    });

    it.each(['a1/x', '../a1', '_global', 'x'.repeat(65)])('ID の形でない areaId（%j）は、読まずに 400', async (areaId) => {
      const read = vi.spyOn(repos.areas, 'get');
      const res = await post({ ...base, areaId });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('指定されたエリアが存在しません');
      expect(read).not.toHaveBeenCalled();
    });
  });

  describe('境界', () => {
    it.each([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ])('position の端（%j）は保存する', async (position) => {
      const res = await post({ ...base, position });
      expect(res.status).toBe(200);
      expect((await res.json()).spot.position).toEqual(position);
    });

    it('name は 100 文字まで、101 文字は 400', async () => {
      expect((await post({ ...base, name: 'あ'.repeat(100) })).status).toBe(200);
      const res = await post({ ...base, name: 'あ'.repeat(101) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('name は 100 文字以内にしてください');
    });

    it('description は 2,000 文字まで、2,001 文字は 400', async () => {
      expect((await post({ ...base, description: 'あ'.repeat(2000) })).status).toBe(200);
      const res = await post({ ...base, description: 'あ'.repeat(2001) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('description は 2,000 文字以内にしてください');
    });

    // url は来館者の画面にそのまま埋め込まれるので、長さに上限を設ける（trim の後で数える）
    it('url は 2,000 文字まで、2,001 文字は 400', async () => {
      const prefix = 'https://example.com/';
      const atLimit = prefix + 'a'.repeat(2000 - prefix.length);
      const ok = await post({ ...base, url: ` ${atLimit} ` });
      expect(ok.status).toBe(200);
      expect((await ok.json()).spot.url).toBe(atLimit);
      const res = await post({ ...base, url: `${atLimit}a` });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: 'url は 2,000 文字以内にしてください' });
      expect(await repos.spots.list()).toHaveLength(1);
    });

    it('ラベルは 1 個 30 文字・20 個まで、超えると 400', async () => {
      const labels = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(30, 'x'));
      expect((await post({ ...base, labels })).status).toBe(200);
      expect((await post({ ...base, labels: ['x'.repeat(31)] })).status).toBe(400);
      expect((await post({ ...base, labels: [...labels, 'extra'] })).status).toBe(400);
    });
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.spots, 'save').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await post(base);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to create spot' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'spots.create_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});
