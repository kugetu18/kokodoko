import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { AnchorPoint } from '@/lib/types';
import { DELETE } from './route';

/** 保存先の SDK の例外に相当する文言（応答に出してはいけない）。 */
const INTERNAL = 'firestore: projects/secret-project/databases/(default) unavailable';

const anchor = (id: string): AnchorPoint => ({
  id,
  areaId: 'a1',
  label: `入口 ${id}`,
  position: { x: 0.3, y: 0.4 },
  createdAt: 1,
});

function del(anchorId: string) {
  const request = new NextRequest(`http://localhost/api/anchors/${anchorId}`, { method: 'DELETE' });
  return DELETE(request, { params: Promise.resolve({ anchorId }) });
}

let repos: ReturnType<typeof createMemoryRepositories>;

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
  // 試験ごとにアンカー q1・q2 を持つメモリの保存先を使う。
  repos = createMemoryRepositories({
    areas: [{ id: 'a1', name: 'エリア', createdAt: 1 }],
    anchorPoints: [anchor('q1'), anchor('q2')],
  });
  __setRepositoriesForTest(repos);
  logs = captureLogs();
});

afterEach(() => {
  __setRepositoriesForTest(null);
});

describe('DELETE /api/anchors/[anchorId]', () => {
  it('指定したアンカーだけを削除する', async () => {
    const res = await del('q1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(await repos.anchorPoints.get('q1')).toBeNull();
    expect(await repos.anchorPoints.get('q2')).toEqual(anchor('q2'));
  });

  it('存在しなければ 404 で、何も消さない', async () => {
    const remove = vi.spyOn(repos.anchorPoints, 'delete');
    const res = await del('ghost');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: 'not found' });
    expect(remove).not.toHaveBeenCalled();
  });

  it.each(['q1/x', '..', 'x'.repeat(65)])('ID の形でない anchorId（%j）は、読まずに 404', async (anchorId) => {
    const read = vi.spyOn(repos.anchorPoints, 'get');
    const res = await del(anchorId);
    expect(res.status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it('64 文字の ID は、形に合うので読み取りまで進む（無ければ 404）', async () => {
    const read = vi.spyOn(repos.anchorPoints, 'get');
    expect((await del('x'.repeat(64))).status).toBe(404);
    expect(read).toHaveBeenCalledWith('x'.repeat(64));
  });

  it('削除の失敗は 500 で固定の文言（内部の文言は出さない）', async () => {
    vi.spyOn(repos.anchorPoints, 'delete').mockRejectedValueOnce(new Error(INTERNAL));
    const res = await del('q1');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret-project');
    expect(JSON.parse(text)).toEqual({ success: false, error: 'failed to delete anchor' });
    expect(logs).toEqual([
      expect.objectContaining({ severity: 'ERROR', event: 'anchors.delete_failed', error: expect.objectContaining({ message: INTERNAL }) }),
    ]);
  });
});
