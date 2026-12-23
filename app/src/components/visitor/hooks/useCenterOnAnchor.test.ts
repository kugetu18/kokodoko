// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_ZOOM } from './mapGeometry';
import { createScrollElement, stubMatchMedia } from './testing';
import { useCenterOnAnchor, type UseCenterOnAnchorOptions } from './useCenterOnAnchor';

afterEach(cleanup);

// 400×600 の入れ物では、縦横比 4:3 の地図は 2 倍で縦を埋め、0.5（縦長）の地図は 1 倍のままになる
const TALL_MAP = 0.5;

function setup(overrides: Partial<UseCenterOnAnchorOptions> = {}, size = { width: 400, height: 600 }) {
  const { el, scrollTo } = createScrollElement(size);
  const setZoom = vi.fn();
  const initial: UseCenterOnAnchorOptions = {
    scrollRef: { current: el },
    zoom: 1,
    setZoom,
    anchor: { x: 0.5, y: 0.5 },
    signature: 'anchor:0',
    ...overrides,
  };
  const view = renderHook((props: UseCenterOnAnchorOptions) => useCenterOnAnchor(props), { initialProps: initial });
  return { scrollTo, setZoom, initial, rerender: view.rerender };
}

describe('初回', () => {
  it('横長の地図は縦を埋める倍率にして、その倍率の描画のあとで現在地を中央に置く', () => {
    const { scrollTo, setZoom, initial, rerender } = setup();
    expect(setZoom).toHaveBeenCalledWith(2);
    // 倍率が描画に反映される前は、寄せない
    expect(scrollTo).not.toHaveBeenCalled();
    rerender({ ...initial });
    expect(scrollTo).not.toHaveBeenCalled();
    rerender({ ...initial, zoom: 2 });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ left: 400, top: 300, behavior: 'auto' });
  });

  // 390×700 の画面に縦横比 2.5:1 の地図を置くと、縦を埋める倍率（約 4.49）が上限を超える
  it('縦を埋める倍率が上限を超える地図は、上限の倍率で現在地を中央に置く', () => {
    const { scrollTo, setZoom, initial, rerender } = setup({ mapAspectRatio: 2.5 }, { width: 390, height: 700 });
    expect(setZoom).toHaveBeenCalledWith(MAX_ZOOM);
    rerender({ ...initial, zoom: MAX_ZOOM });
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 780, top: 312, behavior: 'auto' });
  });

  it('すでに上限の倍率なら、倍率は変えずに、その場で現在地を中央に置く', () => {
    const { scrollTo, setZoom } = setup({ mapAspectRatio: 2.5, zoom: MAX_ZOOM }, { width: 390, height: 700 });
    expect(setZoom).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 780, top: 312, behavior: 'auto' });
  });

  it('寄せたあとに倍率が変わっても、寄せ直さない', () => {
    const { scrollTo, initial, rerender } = setup();
    rerender({ ...initial, zoom: 2 });
    rerender({ ...initial, zoom: 3 });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('倍率を変える必要が無ければ、その場で滑らせずに置く', () => {
    const { scrollTo, setZoom } = setup({ mapAspectRatio: TALL_MAP });
    expect(setZoom).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledWith({ left: 200, top: 400, behavior: 'auto' });
  });

  it('入れ物の寸法が確定するまで待つ', () => {
    const { scrollTo, setZoom, initial, rerender } = setup({ ready: false, mapAspectRatio: TALL_MAP });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(setZoom).not.toHaveBeenCalled();
    rerender({ ...initial, ready: true });
    expect(scrollTo).toHaveBeenCalledWith({ left: 200, top: 400, behavior: 'auto' });
  });

  it('入れ物がまだ無ければ何もしない', () => {
    const { scrollTo, setZoom } = setup({ scrollRef: { current: null } });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(setZoom).not.toHaveBeenCalled();
  });

  it('入れ物の寸法が 0 なら、倍率も位置も変えない', () => {
    const { scrollTo, setZoom } = setup({}, { width: 0, height: 0 });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(setZoom).not.toHaveBeenCalled();
  });

  it('倍率の描画の前に入れ物が無くなったら、何もしない', () => {
    const { el, scrollTo } = createScrollElement({ width: 400, height: 600 });
    const scrollRef: { current: HTMLDivElement | null } = { current: el };
    const { initial, rerender } = setup({ scrollRef });
    scrollRef.current = null;
    rerender({ ...initial, zoom: 2 });
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('検索のクリア', () => {
  it('signature が変わると、倍率は変えずに滑らかに戻す', () => {
    const { scrollTo, setZoom, initial, rerender } = setup();
    rerender({ ...initial, zoom: 2 });
    rerender({ ...initial, zoom: 2, signature: 'anchor:1' });
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 400, top: 300, behavior: 'smooth' });
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(setZoom).toHaveBeenCalledTimes(1);
  });

  it('モーション低減が有効なら、滑らせずに戻す', () => {
    stubMatchMedia(true);
    const { scrollTo, initial, rerender } = setup({ mapAspectRatio: TALL_MAP });
    rerender({ ...initial, signature: 'anchor:1' });
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'auto' }));
  });

  it('現在地の座標が変わっただけでは、寄せ直さない', () => {
    const { scrollTo, initial, rerender } = setup({ mapAspectRatio: TALL_MAP });
    rerender({ ...initial, anchor: { x: 0, y: 0 } });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});
