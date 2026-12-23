// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScrollElement, stubMatchMedia } from './testing';
import { usePanToSpot, type UsePanToSpotOptions } from './usePanToSpot';

afterEach(cleanup);

beforeEach(() => {
  vi.stubGlobal('innerHeight', 800);
});

/** 400×600 の入れ物に、縦横比 4:3 の地図を 2 倍で表示し、中央の点へ寄せる設定。 */
function setup(overrides: Partial<UsePanToSpotOptions> = {}, size = { width: 400, height: 600 }) {
  const { el, scrollTo } = createScrollElement(size);
  const initial: UsePanToSpotOptions = {
    scrollRef: { current: el },
    zoom: 2,
    target: { x: 0.5, y: 0.5 },
    signature: 'spot-1|1',
    ...overrides,
  };
  const view = renderHook((props: UsePanToSpotOptions) => usePanToSpot(props), { initialProps: initial });
  return { scrollTo, initial, rerender: view.rerender };
}

describe('usePanToSpot', () => {
  it('指定の点を、入れ物の中央へ滑らかに寄せる', () => {
    const { scrollTo } = setup();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ left: 400, top: 300, behavior: 'smooth' });
  });

  it('検索バーとシートに覆われた分を除いた範囲の中央へ寄せる', () => {
    const { scrollTo } = setup({ topInsetPx: 100, bottomInsetVh: 25 });
    expect(scrollTo).toHaveBeenCalledWith({ left: 400, top: 350, behavior: 'smooth' });
  });

  it('モーション低減が有効なら、滑らせずに移す', () => {
    stubMatchMedia(true);
    const { scrollTo } = setup();
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
  });

  it('signature が同じ間は、倍率や点が変わっても寄せ直さない', () => {
    const { scrollTo, initial, rerender } = setup();
    rerender({ ...initial, zoom: 3, target: { x: 0, y: 0 }, topInsetPx: 50 });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('signature が変わると、その時点の倍率と点で寄せ直す', () => {
    const { scrollTo, initial, rerender } = setup();
    rerender({ ...initial, zoom: 1, target: { x: 1, y: 1 }, signature: 'spot-2|2' });
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 400, top: 300, behavior: 'smooth' });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it.each([0, Number.NaN, -1, undefined])('地図の縦横比が %s なら、4:3 として計算する', (mapAspectRatio) => {
    const { scrollTo } = setup({ mapAspectRatio });
    expect(scrollTo).toHaveBeenCalledWith({ left: 400, top: 300, behavior: 'smooth' });
  });

  it('寄せる点が無ければ何もしない', () => {
    expect(setup({ target: null }).scrollTo).not.toHaveBeenCalled();
  });

  it('入れ物がまだ無ければ何もしない', () => {
    expect(setup({ scrollRef: { current: null } }).scrollTo).not.toHaveBeenCalled();
  });

  it('入れ物の寸法が未確定なら何もしない', () => {
    expect(setup({}, { width: 0, height: 0 }).scrollTo).not.toHaveBeenCalled();
  });
});
