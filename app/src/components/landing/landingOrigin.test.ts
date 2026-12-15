import { describe, expect, it, vi } from 'vitest';
import { isLandingAppOrigin, readLandingAppOrigin } from './landingOrigin';

describe('readLandingAppOrigin', () => {
  // 要求のたびに今の環境変数を読む（ビルド時の値で固まらない）。前後の空白は落とす
  it('APP_ORIGIN の値を、前後の空白を落として返す', () => {
    vi.stubEnv('APP_ORIGIN', ' https://app.example.com\n');
    expect(readLandingAppOrigin()).toBe('https://app.example.com');
    vi.stubEnv('APP_ORIGIN', 'http://localhost:8081');
    expect(readLandingAppOrigin()).toBe('http://localhost:8081');
  });

  // 未設定と空白だけは「無い」として扱う
  it('未設定・空白だけなら undefined', () => {
    vi.stubEnv('APP_ORIGIN', undefined);
    expect(readLandingAppOrigin()).toBeUndefined();
    vi.stubEnv('APP_ORIGIN', '   ');
    expect(readLandingAppOrigin()).toBeUndefined();
  });
});

describe('isLandingAppOrigin', () => {
  // 形の判定は認証の設定と同じ決まり（https か、ループバックの http の origin だけ）
  it.each([
    ['https://app.example.com', true],
    ['http://localhost:8081', true],
    ['http://app.example.com', false],
    ['https://app.example.com/', false],
    ['https://app.example.com/lp', false],
  ])('%s → %s', (value, expected) => {
    expect(isLandingAppOrigin(value)).toBe(expected);
  });
});
