import { afterEach, describe, expect, it, vi } from 'vitest';
import { incrementSpotsRevision } from '@/lib/areaRevision';
import { captureLogs } from '@/lib/auth/testing';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { Area } from '@/lib/types';

function area(id: string, spotsRevision?: number): Area {
  return { id, name: id, createdAt: 1, ...(spotsRevision !== undefined ? { spotsRevision } : {}) };
}

afterEach(() => {
  __setRepositoriesForTest(null);
});

describe('incrementSpotsRevision', () => {
  it('spotsRevision を +1 する', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1', 2)] });
    __setRepositoriesForTest(repos);
    await incrementSpotsRevision('a1');
    expect((await repos.areas.get('a1'))?.spotsRevision).toBe(3);
  });

  it('未設定（0 扱い）のエリアは 1 になる', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1')] });
    __setRepositoriesForTest(repos);
    await incrementSpotsRevision('a1');
    expect((await repos.areas.get('a1'))?.spotsRevision).toBe(1);
  });

  it('他のエリアの spotsRevision は変えない', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1', 5), area('a2', 7)] });
    __setRepositoriesForTest(repos);
    await incrementSpotsRevision('a1');
    expect((await repos.areas.get('a2'))?.spotsRevision).toBe(7);
  });

  it('存在しない id でも throw せず warn だけ出す', async () => {
    const logs = captureLogs();
    __setRepositoriesForTest(createMemoryRepositories());
    await expect(incrementSpotsRevision('missing')).resolves.toBeUndefined();
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'area.revision_increment_failed',
        areaId: 'missing',
        error: expect.stringContaining('missing'),
      }),
    ]);
  });

  it('areaId が空なら何もしない（Repository を呼ばない）', async () => {
    const repos = createMemoryRepositories();
    const spy = vi.spyOn(repos.areas, 'incrementSpotsRevision');
    const logs = captureLogs();
    __setRepositoriesForTest(repos);
    await incrementSpotsRevision('');
    expect(spy).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it('Repository が想定外のエラーを投げても握りつぶす', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1')] });
    vi.spyOn(repos.areas, 'incrementSpotsRevision').mockRejectedValueOnce(new Error('boom'));
    const logs = captureLogs();
    __setRepositoriesForTest(repos);
    await expect(incrementSpotsRevision('a1')).resolves.toBeUndefined();
    expect(logs).toEqual([expect.objectContaining({ event: 'area.revision_increment_failed', error: 'boom' })]);
  });

  it('Error でないものが投げられても、内容を残す', async () => {
    const repos = createMemoryRepositories({ areas: [area('a1')] });
    vi.spyOn(repos.areas, 'incrementSpotsRevision').mockRejectedValueOnce('raw failure');
    const logs = captureLogs();
    __setRepositoriesForTest(repos);
    await incrementSpotsRevision('a1');
    expect(logs).toEqual([expect.objectContaining({ areaId: 'a1', error: 'raw failure' })]);
  });
});

describe('__setRepositoriesForTest', () => {
  it('NODE_ENV=production では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __setRepositoriesForTest(createMemoryRepositories())).toThrow();
    vi.unstubAllEnvs();
  });
});
