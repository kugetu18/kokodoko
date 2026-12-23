// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubMatchMedia } from './testing';
import { prefersReducedMotion, useReducedMotion } from './useReducedMotion';

afterEach(cleanup);

describe('prefersReducedMotion', () => {
  it('設定の今の値を返す', () => {
    const media = stubMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(media.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    media.change(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('matchMedia が無い環境では false', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('window が無い環境（サーバーでの描画）では false', () => {
    stubMatchMedia(true);
    vi.stubGlobal('window', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe('useReducedMotion', () => {
  it('モーション低減が有効なら true', () => {
    stubMatchMedia(true);
    expect(renderHook(() => useReducedMotion()).result.current).toBe(true);
  });

  it('設定の切り替えに、両方向で追従する', () => {
    const media = stubMatchMedia(false);
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    act(() => media.change(true));
    expect(result.current).toBe(true);
    act(() => media.change(false));
    expect(result.current).toBe(false);
  });

  it('使い終わったら、切り替えの購読を解除する', () => {
    const media = stubMatchMedia();
    const { unmount } = renderHook(() => useReducedMotion());
    expect(media.listenerCount()).toBe(1);
    unmount();
    expect(media.listenerCount()).toBe(0);
  });

  it('matchMedia が無い環境では false のまま', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(renderHook(() => useReducedMotion()).result.current).toBe(false);
  });
});
