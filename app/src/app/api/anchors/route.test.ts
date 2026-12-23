import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { AnchorPoint } from '@/lib/types';
import { GET, POST } from './route';

/** 保存先の SDK の例外に相当する文言（応答に出してはいけない）。 */
const INTERNAL = 'firestore: projects/secret-project/databases/(default) unavailable';

// POST /api/anchors に本文を文字列のまま送る。
function postRaw(body: string) {
  return POST(
    new NextRequest('http://localhost/api/anchors', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

// POST /api/anchors に JSON を送る。
const post = (body: unknown) => postRaw(JSON.stringify(body));

function get(query = '') {
  return GET(new NextRequest(`http://localhost/api/anchors${query}`));
}

const anchor = (id: string, areaId: string): AnchorPoint => ({
  id,
  areaId,
  label: `入口 ${id}`,
  position: { x: 0.3, y: 0.4 },
  createdAt: 1,
});

const base = { areaId: 'a1', label: '正面入口', position: { x: 0.5, y: 0.5 } };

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

describe('GET /api/anchors', () => {
  it('areaId を指定するとそのエリアのアンカーだけを返す', async () => {
    await repos.anchorPoints.save(anchor('q1', 'a1'));
    await repos.anchorPoints.save(anchor('q2', 'a2'));
    const res = await get('?areaId=a2');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, anchors: [anchor('q2', 'a2')] });
  });

  it('areaId を指定しなければ全件を返す', async () => {
    await repos.anchorPoints.save(anchor('q1', 'a1'));
    await repos.anchorPoints.save(anchor('q2', 'a2'));
    const json = await (await get()).json();
    expect(json.anchors.map((a: AnchorPoint) => a.id).sort()).toEqual(['q1', 'q2']);
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.anchorPoints, 'list').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await get();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to list anchors' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'anchors.list_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});

describe('POST /api/anchors', () => {
  it('label を trim して作成し、保存した値を返す', async () => {
    const res = await post({ ...base, label: '  正面入口 ' });
    expect(res.status).toBe(200);
    const { success, anchor: saved } = await res.json();
    expect(success).toBe(true);
    expect(saved.id).toMatch(/^anchor_/);
    expect(saved).toMatchObject({ areaId: 'a1', label: '正面入口', position: { x: 0.5, y: 0.5 } });
    expect(await repos.anchorPoints.get(saved.id)).toEqual(saved);
  });

  describe('入力の誤りは 400 で、何も保存しない', () => {
    it.each([
      ['areaId が無い', { label: 'x', position: { x: 0, y: 0 } }, 'areaId / label は必須です'],
      ['label が無い', { areaId: 'a1', position: { x: 0, y: 0 } }, 'areaId / label は必須です'],
      ['label が空白だけ', { ...base, label: ' ' }, 'areaId / label は必須です'],
      ['areaId が文字列でない', { ...base, areaId: ['a1'] }, 'areaId / label は必須です'],
      ['label が文字列でない', { ...base, label: 1 }, 'label は文字列で指定してください'],
      ['position が無い', { areaId: 'a1', label: 'x' }, 'position は 0.0〜1.0 の正規化座標です'],
      ['y が 1 超', { ...base, position: { x: 0.5, y: 1.01 } }, 'position は 0.0〜1.0 の正規化座標です'],
      ['x が数値でない', { ...base, position: { x: 'abc', y: 0.5 } }, 'position は 0.0〜1.0 の正規化座標です'],
    ])('%s', async (_label, body, error) => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error });
      expect(await repos.anchorPoints.list()).toEqual([]);
    });

    it('本文が JSON でない', async () => {
      const res = await postRaw('label=x');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
    });
  });

  describe('親のエリア', () => {
    it('存在しないエリアは 400 で、何も保存しない', async () => {
      const res = await post({ ...base, areaId: 'ghost' });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '指定されたエリアが存在しません' });
      expect(await repos.anchorPoints.list()).toEqual([]);
    });

    it('ID の形でない areaId は、読まずに 400', async () => {
      const read = vi.spyOn(repos.areas, 'get');
      const res = await post({ ...base, areaId: 'a1/anchorPoints/x' });
      expect(res.status).toBe(400);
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
      expect((await res.json()).anchor.position).toEqual(position);
    });

    it('label は 100 文字まで、101 文字は 400', async () => {
      expect((await post({ ...base, label: 'あ'.repeat(100) })).status).toBe(200);
      const res = await post({ ...base, label: 'あ'.repeat(101) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('label は 100 文字以内にしてください');
    });
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.anchorPoints, 'save').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await post(base);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to create anchor' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'anchors.create_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});
