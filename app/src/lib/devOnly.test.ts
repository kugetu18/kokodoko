import { describe, expect, it, vi } from 'vitest';
import { assertDevOnlySelection } from './devOnly';

describe('assertDevOnlySelection', () => {
  it('production では変数名・値・代替を含む文言で throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => assertDevOnlySelection('DATA_STORE', 'memory', 'firestore')).toThrow(
      'DATA_STORE=memory は開発・テスト専用で、本番（NODE_ENV=production）では選べません。firestore を指定してください。',
    );
  });

  it.each(['development', 'test'])('%s では何もしない', (nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    expect(() => assertDevOnlySelection('DATA_STORE', 'memory', 'firestore')).not.toThrow();
  });

  it('NODE_ENV が未設定でも何もしない', () => {
    vi.stubEnv('NODE_ENV', undefined);
    expect(process.env.NODE_ENV).toBeUndefined();
    expect(() => assertDevOnlySelection('DATA_STORE', 'memory', 'firestore')).not.toThrow();
  });
});
