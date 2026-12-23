import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';

// firebase-admin は static import せず vi.mock だけで差し替える（ESLint の境界制限のため）。
const sdk = vi.hoisted(() => ({
  initializeApp: vi.fn(),
  getApps: vi.fn(),
  getApp: vi.fn(),
}));

vi.mock('firebase-admin/app', () => sdk);

import { getAdminApp } from './firebase';

describe('getAdminApp', () => {
  let logs: ReturnType<typeof captureLogs>;

  beforeEach(() => {
    sdk.initializeApp.mockReset().mockReturnValue({ name: 'new-app' });
    sdk.getApps.mockReset().mockReturnValue([]);
    sdk.getApp.mockReset().mockReturnValue({ name: 'existing-app' });
    logs = captureLogs();
  });

  it('projectId を渡すと initializeApp に渡る', () => {
    expect(getAdminApp({ projectId: 'proj-1' })).toEqual({ name: 'new-app' });
    expect(sdk.initializeApp).toHaveBeenCalledWith({ projectId: 'proj-1' });
  });

  it('渡さないと projectId を含めずに initializeApp を呼ぶ（env は読まない）', () => {
    vi.stubEnv('GCP_PROJECT_ID', 'env-proj');
    vi.stubEnv('FIREBASE_PROJECT_ID', 'env-proj');
    vi.stubEnv('FIREBASE_CONFIG', '{"projectId":"env-proj"}');
    getAdminApp();
    expect(sdk.initializeApp).toHaveBeenCalledTimes(1);
    expect(sdk.initializeApp.mock.calls[0][0]).not.toHaveProperty('projectId');
    expect(logs).toEqual([expect.objectContaining({ severity: 'WARNING', event: 'firebase.project_id_missing' })]);
  });

  it('初期化済みなら既存の App を返し、initializeApp を呼ばない', () => {
    sdk.getApps.mockReturnValue([{ name: 'existing-app' }]);
    expect(getAdminApp({ projectId: 'proj-1' })).toEqual({ name: 'existing-app' });
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it('初期化済みの App の projectId と引数が異なれば warn を出し、既存の App を返す', () => {
    sdk.getApps.mockReturnValue([{ name: 'existing-app' }]);
    sdk.getApp.mockReturnValue({ name: 'existing-app', options: { projectId: 'old-proj' } });
    expect(getAdminApp({ projectId: 'new-proj' })).toEqual({ name: 'existing-app', options: { projectId: 'old-proj' } });
    expect(sdk.initializeApp).not.toHaveBeenCalled();
    expect(logs).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        event: 'firebase.project_id_mismatch',
        existingProjectId: 'old-proj',
        requestedProjectId: 'new-proj',
      }),
    ]);
  });

  it('初期化済みの App の projectId と引数が同じ、またはどちらかが無ければ warn を出さない', () => {
    sdk.getApps.mockReturnValue([{ name: 'existing-app' }]);
    sdk.getApp.mockReturnValue({ name: 'existing-app', options: { projectId: 'proj-1' } });
    getAdminApp({ projectId: 'proj-1' });
    getAdminApp();
    sdk.getApp.mockReturnValue({ name: 'existing-app', options: {} });
    getAdminApp({ projectId: 'proj-1' });
    expect(logs).toEqual([]);
  });
});
