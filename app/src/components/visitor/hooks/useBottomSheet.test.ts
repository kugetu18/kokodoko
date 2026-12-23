// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pointerEvent } from './testing';
import { useBottomSheet, type SheetState } from './useBottomSheet';

afterEach(cleanup);

// 画面の高さを 1000px にする。各段の高さは hidden 0px、peek 300px、expanded 650px になる
beforeEach(() => {
  vi.stubGlobal('innerHeight', 1000);
});

function mount(initial?: SheetState) {
  return renderHook(() => useBottomSheet(initial)).result;
}

/** ドラッグハンドル。pointer capture の呼び出しを記録する。 */
function handle() {
  return { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
}

describe('開閉', () => {
  it('何も指定しなければ hidden で始まる', () => {
    const sheet = mount();
    expect(sheet.current).toMatchObject({ state: 'hidden', isDragging: false, draggingHeightPx: null });
  });

  it.each<[SheetState, SheetState]>([
    ['hidden', 'peek'],
    ['peek', 'peek'],
    ['expanded', 'expanded'],
  ])('open: %s → %s', (initial, next) => {
    const sheet = mount(initial);
    act(() => sheet.current.open());
    expect(sheet.current.state).toBe(next);
  });

  it('close はどの段からでも hidden にし、snapTo は指定の段にする', () => {
    const sheet = mount('expanded');
    act(() => sheet.current.close());
    expect(sheet.current.state).toBe('hidden');
    act(() => sheet.current.snapTo('expanded'));
    expect(sheet.current.state).toBe('expanded');
  });

  it.each<[SheetState, SheetState]>([
    ['hidden', 'peek'],
    ['peek', 'expanded'],
    ['expanded', 'expanded'],
  ])('stepOpen: %s → %s', (initial, next) => {
    const sheet = mount(initial);
    act(() => sheet.current.stepOpen());
    expect(sheet.current.state).toBe(next);
  });

  it.each<[SheetState, SheetState]>([
    ['expanded', 'peek'],
    ['peek', 'hidden'],
    ['hidden', 'hidden'],
  ])('stepClose: %s → %s', (initial, next) => {
    const sheet = mount(initial);
    act(() => sheet.current.stepClose());
    expect(sheet.current.state).toBe(next);
  });
});

describe('ドラッグ', () => {
  it('押した時点の段の高さから始め、指の動きの分だけ高さを変える', () => {
    const sheet = mount('peek');
    const el = handle();
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 500, currentTarget: el })));
    expect(sheet.current).toMatchObject({ isDragging: true, draggingHeightPx: 300 });
    expect(el.setPointerCapture).toHaveBeenCalledWith(1);
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY: 400 })));
    expect(sheet.current.draggingHeightPx).toBe(400);
  });

  it.each([
    ['上へ大きく動かしても expanded の高さまで', -5000, 650],
    ['下へ大きく動かしても 0 まで', 5000, 0],
  ])('%s', (_label, clientY, height) => {
    const sheet = mount('peek');
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 500, currentTarget: handle() })));
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY })));
    expect(sheet.current.draggingHeightPx).toBe(height);
  });

  // peek（300px）から始め、指を離した高さに最も近い段にする。ちょうど中間は、低い方の段にする
  it.each<[number, SheetState]>([
    [0, 'hidden'],
    [150, 'hidden'],
    [151, 'peek'],
    [475, 'peek'],
    [476, 'expanded'],
    [650, 'expanded'],
  ])('高さ %ipx で離すと %s', (height, next) => {
    const sheet = mount('peek');
    const el = handle();
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 700, currentTarget: el })));
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY: 700 - (height - 300) })));
    act(() => sheet.current.handleProps.onPointerUp(pointerEvent({ currentTarget: el })));
    expect(sheet.current).toMatchObject({ state: next, isDragging: false, draggingHeightPx: null });
    expect(el.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it('中断（pointercancel）でも、近い段にして終える', () => {
    const sheet = mount('peek');
    const el = handle();
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 500, currentTarget: el })));
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY: 200 })));
    act(() => sheet.current.handleProps.onPointerCancel(pointerEvent({ currentTarget: el })));
    expect(sheet.current).toMatchObject({ state: 'expanded', isDragging: false });
  });

  it('マウスの左ボタン以外では始めない', () => {
    const sheet = mount('peek');
    const el = handle();
    act(() =>
      sheet.current.handleProps.onPointerDown(pointerEvent({ pointerType: 'mouse', button: 2, currentTarget: el })),
    );
    expect(sheet.current.isDragging).toBe(false);
    expect(el.setPointerCapture).not.toHaveBeenCalled();
  });

  it('マウスの左ボタンでは始める', () => {
    const sheet = mount('peek');
    act(() =>
      sheet.current.handleProps.onPointerDown(pointerEvent({ pointerType: 'mouse', currentTarget: handle() })),
    );
    expect(sheet.current.isDragging).toBe(true);
  });

  it('別の指の移動と離す操作は無視する', () => {
    const sheet = mount('peek');
    const el = handle();
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 500, currentTarget: el })));
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ pointerId: 2, clientY: 0 })));
    act(() => sheet.current.handleProps.onPointerUp(pointerEvent({ pointerId: 2, currentTarget: el })));
    expect(sheet.current).toMatchObject({ state: 'peek', isDragging: true, draggingHeightPx: 300 });
    expect(el.releasePointerCapture).not.toHaveBeenCalled();
  });

  it('押していないのに移動や離す操作が来ても、何もしない', () => {
    const sheet = mount('peek');
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY: 0 })));
    act(() => sheet.current.handleProps.onPointerUp(pointerEvent()));
    expect(sheet.current).toMatchObject({ state: 'peek', isDragging: false, draggingHeightPx: null });
  });

  it('pointer capture の取得と解放が失敗しても、ドラッグは続けられる', () => {
    const sheet = mount('peek');
    const failing = () => {
      throw new Error('InvalidPointerId');
    };
    const el = { setPointerCapture: vi.fn(failing), releasePointerCapture: vi.fn(failing) };
    act(() => sheet.current.handleProps.onPointerDown(pointerEvent({ clientY: 500, currentTarget: el })));
    act(() => sheet.current.handleProps.onPointerMove(pointerEvent({ clientY: 100 })));
    act(() => sheet.current.handleProps.onPointerUp(pointerEvent({ currentTarget: el })));
    expect(sheet.current).toMatchObject({ state: 'expanded', isDragging: false });
  });
});
