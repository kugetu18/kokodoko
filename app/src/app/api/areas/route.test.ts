import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { Area } from '@/lib/types';
import { GET, POST } from './route';

/** 保存先の SDK の例外に相当する文言（応答に出してはいけない）。 */
const INTERNAL = 'firestore: projects/secret-project/databases/(default) unavailable';

// POST /api/areas に本文を文字列のまま送る。
function postRaw(body: string) {
  return POST(
    new NextRequest('http://localhost/api/areas', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

// POST /api/areas に JSON を送る。
const post = (body: unknown) => postRaw(JSON.stringify(body));

let repos: ReturnType<typeof createMemoryRepositories>;

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  // 試験ごとに空のメモリの保存先を使う。
  repos = createMemoryRepositories();
  __setRepositoriesForTest(repos);
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
});

describe('GET /api/areas', () => {
  it('全エリアを作成順に返す', async () => {
    await repos.areas.save({ id: 'a2', name: '2', createdAt: 2 });
    await repos.areas.save({ id: 'a1', name: '1', createdAt: 1 });
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.areas.map((a: Area) => a.id)).toEqual(['a1', 'a2']);
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.areas, 'list').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await GET();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to list areas' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.list_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});

describe('POST /api/areas', () => {
  it('name を trim して作成し、保存した値を返す', async () => {
    const res = await post({ name: '  本館 ' });
    expect(res.status).toBe(200);
    const { success, area } = await res.json();
    expect(success).toBe(true);
    expect(area.id).toMatch(/^area_/);
    expect(area.name).toBe('本館');
    expect(area).not.toHaveProperty('domain');
    expect(await repos.areas.get(area.id)).toMatchObject({ id: area.id, name: '本館' });
  });

  it('既知の domain は保存し、未知の文字列は無視する', async () => {
    expect((await (await post({ name: 'x', domain: 'zoo' })).json()).area.domain).toBe('zoo');
    const unknown = await post({ name: 'y', domain: 'castle' });
    expect(unknown.status).toBe(200);
    expect((await unknown.json()).area).not.toHaveProperty('domain');
  });

  describe('入力の誤りは 400 で、何も保存しない', () => {
    it.each([
      ['name が無い', {}, 'name は必須です'],
      ['name が空白だけ', { name: '  ' }, 'name は必須です'],
      ['name が文字列でない', { name: 1 }, 'name は文字列で指定してください'],
      ['domain が文字列でない', { name: 'x', domain: ['zoo'] }, 'domain は文字列で指定してください'],
    ])('%s', async (_label, body, error) => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error });
      expect(await repos.areas.list()).toEqual([]);
    });

    it('本文が JSON でない', async () => {
      const res = await postRaw('');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ success: false, error: '本文は JSON のオブジェクトで送ってください' });
    });
  });

  it('境界: name は 100 文字まで、101 文字は 400', async () => {
    expect((await post({ name: 'あ'.repeat(100) })).status).toBe(200);
    const res = await post({ name: 'あ'.repeat(101) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('name は 100 文字以内にしてください');
    expect(await repos.areas.list()).toHaveLength(1);
  });

  it('保存先の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.areas, 'save').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await post({ name: '本館' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to create area' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'areas.create_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});
