// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pointerEvent, stubMatchMedia } from './testing';
import {
  ZOOM_STEP_IN,
  ZOOM_STEP_OUT,
  useMapGesture,
  type UseMapGestureOptions,
  type UseMapGestureResult,
} from './useMapGesture';

// 数値の前提：入れ物は 400×600、地図の縦横比は既定の 4:3。倍率の下限は 0.8、倍率 1 で地図の全体が収まる。
// 地図の手前には、入れ物の半分（200, 300）の余白がある。
const size = { width: 400, height: 600 };

/** ResizeObserver の偽物。notify で、寸法の変化の通知を届ける。 */
function stubResizeObserver() {
  const observed: Element[] = [];
  const disconnect = vi.fn();
  let notify: () => void = () => {};
  class FakeResizeObserver {
    constructor(callback: () => void) {
      notify = callback;
    }
    observe(target: Element) {
      observed.push(target);
    }
    disconnect = disconnect;
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  return { observed, disconnect, notify: () => notify() };
}

let observer: ReturnType<typeof stubResizeObserver>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('innerHeight', 800);
  observer = stubResizeObserver();
  size.width = 400;
  size.height = 600;
  // 入れ物の寸法は、最初の描画の直後に読まれるので、要素ができる前から差し替えておく
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => size.height);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** フックを、実際のスクロール領域の要素（中にボタンが 1 つ）につないで描く。 */
function mount(options: UseMapGestureOptions = {}) {
  const hook = {} as { current: UseMapGestureResult };
  function Harness(props: UseMapGestureOptions) {
    const gesture = useMapGesture(props);
    hook.current = gesture;
    return createElement('div', { ref: gesture.scrollRef }, createElement('button', { type: 'button' }, 'ピン'));
  }
  const view = render(createElement(Harness, options));
  const el = view.container.firstElementChild as HTMLDivElement;
  const scrollTo = vi.fn();
  const setPointerCapture = vi.fn();
  const releasePointerCapture = vi.fn();
  Object.defineProperties(el, {
    scrollLeft: { writable: true, value: 0 },
    scrollTop: { writable: true, value: 0 },
    scrollWidth: { writable: true, value: 1000 },
    scrollHeight: { writable: true, value: 1200 },
    scrollTo: { value: scrollTo },
    setPointerCapture: { value: setPointerCapture },
    releasePointerCapture: { value: releasePointerCapture },
  });
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: size.width, height: size.height }) as DOMRect;

  type Extra = Parameters<typeof pointerEvent>[0];
  const event = (pointerId: number, clientX: number, clientY: number, extra: Extra = {}) =>
    pointerEvent({ pointerId, clientX, clientY, target: el, ...extra });
  const down = (id: number, x: number, y: number, extra?: Extra) =>
    act(() => hook.current.handlers.onPointerDown(event(id, x, y, extra)));
  const move = (id: number, x: number, y: number) => act(() => hook.current.handlers.onPointerMove(event(id, x, y)));
  const up = (id: number, x: number, y: number) => act(() => hook.current.handlers.onPointerUp(event(id, x, y)));

  return {
    hook,
    el,
    scrollTo,
    setPointerCapture,
    releasePointerCapture,
    event,
    down,
    move,
    up,
    unmount: view.unmount,
    tap: (x = 300, y = 400) => {
      down(1, x, y);
      up(1, x, y);
    },
    scrollAt: (left: number, top: number) => {
      el.scrollLeft = left;
      el.scrollTop = top;
    },
    setZoom: (next: number) => act(() => hook.current.setZoom(next)),
    resize: (width: number, height: number) => {
      size.width = width;
      size.height = height;
      act(() => observer.notify());
    },
  };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const scrollOf = (el: HTMLDivElement) => [el.scrollLeft, el.scrollTop];

describe('倍率と寸法', () => {
  it('最初は倍率 1 で、入れ物の寸法を測って持つ', () => {
    const map = mount();
    expect(map.hook.current).toMatchObject({
      zoom: 1,
      minZoom: 0.8,
      maxZoom: 4,
      isPanning: false,
      containerSize: { w: 400, h: 600 },
    });
    expect(observer.observed).toEqual([map.el]);
  });

  it('倍率の下限は、地図の全体が収まる倍率が 0.8 より小さければ、そちらにする', () => {
    size.width = 800;
    size.height = 300;
    expect(mount().hook.current.minZoom).toBe(0.5);
  });

  it('外から設定する倍率は、下限と上限の間に収める。関数でも指定できる', () => {
    const map = mount();
    map.setZoom(10);
    expect(map.hook.current.zoom).toBe(4);
    map.setZoom(0.1);
    expect(map.hook.current.zoom).toBe(0.8);
    act(() => map.hook.current.setZoom((prev) => prev * 2));
    expect(map.hook.current.zoom).toBe(1.6);
  });

  it('入れ物の要素につながっていない間は、操作しても何も起きない', () => {
    const { result } = renderHook(() => useMapGesture());
    act(() => {
      result.current.zoomByFactor(2);
      result.current.handlers.onPointerDown(pointerEvent());
      result.current.handlers.onPointerMove(pointerEvent());
      result.current.handlers.onPointerUp(pointerEvent());
    });
    expect(result.current).toMatchObject({ zoom: 1, isPanning: false, containerSize: { w: 0, h: 0 } });
  });
});

describe('ボタンでの拡大・縮小', () => {
  it('入れ物の中央に見えている点を保って拡大する', () => {
    const map = mount();
    map.scrollAt(50, 40);
    act(() => map.hook.current.zoomByFactor(2));
    expect(map.hook.current.zoom).toBe(2);
    expect(scrollOf(map.el)).toEqual([100, 80]);
  });

  it('拡大と縮小の 1 段は、互いに打ち消し合う', () => {
    const map = mount();
    act(() => map.hook.current.zoomByFactor(ZOOM_STEP_IN));
    expect(map.hook.current.zoom).toBe(1.25);
    act(() => map.hook.current.zoomByFactor(ZOOM_STEP_OUT));
    expect(map.hook.current.zoom).toBe(1);
  });

  it('地図の全体が収まる倍率になるときは、地図の全体を中央に寄せる', () => {
    const map = mount();
    map.setZoom(2);
    map.scrollAt(10, 10);
    act(() => map.hook.current.zoomByFactor(0.5));
    expect(scrollOf(map.el)).toEqual([200, 150]);
  });

  it('上限に達していれば、位置も変えない', () => {
    const map = mount();
    map.setZoom(4);
    map.scrollAt(10, 20);
    act(() => map.hook.current.zoomByFactor(2));
    expect(map.hook.current.zoom).toBe(4);
    expect(scrollOf(map.el)).toEqual([10, 20]);
  });
});

describe('1 本指のパン', () => {
  it('指の動きと逆向きにスクロールし、離すと終わる', () => {
    const map = mount();
    map.scrollAt(50, 60);
    map.down(1, 100, 100);
    expect(map.hook.current.isPanning).toBe(true);
    expect(map.setPointerCapture).toHaveBeenCalledWith(1);
    map.move(1, 130, 90);
    expect(scrollOf(map.el)).toEqual([20, 70]);
    map.up(1, 130, 90);
    expect(map.hook.current.isPanning).toBe(false);
    expect(map.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  // 端数の誤差を除くため、はみ出しが 1px を超えるときだけパンする
  it.each([
    ['横だけにはみ出す', 402, 600, true],
    ['縦だけにはみ出す', 400, 602, true],
    ['はみ出しが 1px まで', 401, 601, false],
  ])('%s', (_label, scrollWidth, scrollHeight, panning) => {
    const map = mount();
    Object.assign(map.el, { scrollWidth, scrollHeight });
    map.down(1, 100, 100);
    expect(map.hook.current.isPanning).toBe(panning);
    map.move(1, 90, 90);
    expect(scrollOf(map.el)).toEqual(panning ? [10, 10] : [0, 0]);
  });

  it('中断（pointercancel）でもパンを終える', () => {
    const map = mount();
    map.down(1, 100, 100);
    map.move(1, 150, 150);
    act(() => map.hook.current.handlers.onPointerCancel(map.event(1, 150, 150)));
    expect(map.hook.current.isPanning).toBe(false);
  });

  it('pointer capture の取得と解放が失敗しても、パンできる', () => {
    const map = mount();
    const failing = () => {
      throw new Error('InvalidPointerId');
    };
    map.setPointerCapture.mockImplementation(failing);
    map.releasePointerCapture.mockImplementation(failing);
    map.scrollAt(50, 50);
    map.down(1, 100, 100);
    map.move(1, 90, 90);
    map.up(1, 90, 90);
    expect(scrollOf(map.el)).toEqual([60, 60]);
    expect(map.hook.current.isPanning).toBe(false);
  });
});

describe('地図の操作にしないもの', () => {
  it('押せる要素（ボタンなど）の上で始まった操作は、パンにもタップにもしない', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    const button = map.el.querySelector('button');
    map.down(1, 100, 100, { target: button });
    expect(map.hook.current.isPanning).toBe(false);
    expect(map.setPointerCapture).not.toHaveBeenCalled();
    map.up(1, 100, 100);
    await wait(1000);
    expect(onTap).not.toHaveBeenCalled();
  });

  it('マウスは左ボタン以外を受け付けない', () => {
    const map = mount();
    map.down(1, 100, 100, { pointerType: 'mouse', button: 2 });
    expect(map.setPointerCapture).not.toHaveBeenCalled();
    map.down(1, 100, 100, { pointerType: 'mouse', button: 0 });
    expect(map.setPointerCapture).toHaveBeenCalledTimes(1);
  });

  it('タッチとペンは、button が 0 でなくても受け付ける', () => {
    const map = mount();
    map.down(1, 100, 100, { pointerType: 'pen', button: -1 });
    expect(map.setPointerCapture).toHaveBeenCalledWith(1);
  });

  it('押していない指の移動と離す操作は無視する', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.scrollAt(50, 50);
    map.move(9, 0, 0);
    map.up(9, 0, 0);
    await wait(1000);
    expect(scrollOf(map.el)).toEqual([50, 50]);
    expect(map.releasePointerCapture).not.toHaveBeenCalled();
    expect(onTap).not.toHaveBeenCalled();
  });
});

describe('背景のタップ', () => {
  it('次のタップを待つ 300ms のあとに、onTap を 1 回呼ぶ', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.tap();
    await wait(299);
    expect(onTap).not.toHaveBeenCalled();
    await wait(1);
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['8px までの揺れはタップにする', 8, 1],
    ['8px を超えて動いたら、タップにしない', 9, 0],
  ])('%s', async (_label, distance, calls) => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.down(1, 100, 100);
    map.move(1, 100 + distance, 100);
    // 一度離れてから戻っても、判定は変わらない
    map.move(1, 100, 100);
    map.up(1, 100, 100);
    await wait(300);
    expect(onTap).toHaveBeenCalledTimes(calls);
  });

  it('次のタップを待つ間に画面が消えたら、onTap を呼ばない', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.tap();
    map.unmount();
    await wait(300);
    expect(onTap).not.toHaveBeenCalled();
  });

  it('onTap を渡していなくても、タップできる', async () => {
    const map = mount();
    map.tap();
    await wait(300);
    expect(map.hook.current.zoom).toBe(1);
  });
});

describe('ダブルタップ', () => {
  it('タップした点を保って 2 倍にし、onTap は呼ばない', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.tap(300, 400);
    await wait(299);
    map.tap(300, 400);
    await wait(1000);
    expect(map.hook.current.zoom).toBe(2);
    expect(scrollOf(map.el)).toEqual([100, 100]);
    expect(onTap).not.toHaveBeenCalled();
  });

  it('拡大中にもう一度すると等倍に戻し、地図の全体を中央に寄せる', () => {
    const map = mount();
    map.setZoom(2);
    map.tap();
    map.tap();
    expect(map.hook.current.zoom).toBe(1);
    expect(scrollOf(map.el)).toEqual([200, 150]);
  });

  // 端数の倍率（1.1 まで）は、拡大していないものとして扱う
  it('倍率 1.1 からは、拡大の側にする', () => {
    const map = mount();
    map.setZoom(1.1);
    map.tap();
    map.tap();
    expect(map.hook.current.zoom).toBe(2);
  });

  it('間隔が 300ms 空くと、別々のタップになる', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.tap();
    await wait(300);
    map.tap();
    await wait(300);
    expect(map.hook.current.zoom).toBe(1);
    expect(onTap).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['29px 離れていてもダブルタップ', 29, 2, 0],
    ['30px 離れると別の場所のタップで、onTap は後の 1 回だけ', 30, 1, 1],
  ])('%s', async (_label, distance, zoom, calls) => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.tap(300, 400);
    map.tap(300 + distance, 400);
    await wait(1000);
    expect(map.hook.current.zoom).toBe(zoom);
    expect(onTap).toHaveBeenCalledTimes(calls);
  });
});

describe('2 本指のピンチ', () => {
  /** 指を左右に 100px 離して置く（中点は 200, 300）。 */
  function pinchStart(map: ReturnType<typeof mount>) {
    map.down(1, 150, 300);
    map.down(2, 250, 300);
  }

  it('指の間隔の比で拡大し、中点の下の場所を保つ', () => {
    const map = mount();
    map.scrollAt(100, 100);
    pinchStart(map);
    expect(map.hook.current.isPanning).toBe(false);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(2);
    expect(scrollOf(map.el)).toEqual([150, 200]);
  });

  it('上限より大きくはしない', () => {
    const map = mount();
    pinchStart(map);
    map.move(2, 1150, 300);
    expect(map.hook.current.zoom).toBe(4);
  });

  it('上限で倍率が変わらないときも、指に合わせて位置は動かす', () => {
    const map = mount();
    map.setZoom(4);
    map.scrollAt(100, 100);
    pinchStart(map);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(4);
    expect(scrollOf(map.el)).toEqual([50, 100]);
  });

  it('描画の前に元の倍率へ戻したら、戻した後の位置にする', () => {
    const map = mount();
    map.scrollAt(100, 100);
    pinchStart(map);
    act(() => {
      map.hook.current.handlers.onPointerMove(map.event(2, 350, 300));
      map.hook.current.handlers.onPointerMove(map.event(1, 250, 300));
    });
    expect(map.hook.current.zoom).toBe(1);
    expect(scrollOf(map.el)).toEqual([0, 100]);
  });

  it('3 本目の指があるあいだはピンチを動かさず、離すと続きになる', () => {
    const map = mount();
    pinchStart(map);
    map.down(3, 200, 500);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(1);
    map.up(3, 200, 500);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(2);
  });

  it('指を 1 本離すと終わり、残った指ではパンもタップもしない', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    pinchStart(map);
    map.move(2, 350, 300);
    map.up(2, 350, 300);
    const after = scrollOf(map.el);
    map.move(1, 0, 0);
    expect(scrollOf(map.el)).toEqual(after);
    map.up(1, 0, 0);
    await wait(1000);
    expect(onTap).not.toHaveBeenCalled();
    expect(map.hook.current.zoom).toBe(2);
  });

  /** 指を 200px 離して置き、100px まで縮める（下限の 0.8 になる）。 */
  function pinchOut(map: ReturnType<typeof mount>) {
    map.down(1, 100, 300);
    map.down(2, 300, 300);
    map.move(2, 200, 300);
  }

  it.each([
    ['通常は滑らかに', false, 'smooth'],
    ['モーション低減では滑らせずに', true, 'auto'],
  ])('地図の全体が収まる倍率で指を離すと、%s中央へ寄せる', (_label, reduced, behavior) => {
    stubMatchMedia(reduced);
    const map = mount();
    pinchOut(map);
    map.up(2, 200, 300);
    expect(map.hook.current.zoom).toBe(0.8);
    expect(map.scrollTo).toHaveBeenCalledWith({ left: 160, top: 120, behavior });
  });

  it.each([
    ['検索バー', { topInsetPx: 100 }, 70],
    ['シート', { bottomInsetVh: 25 }, 220],
  ])('中央に寄せる位置は、%sに覆われた分を除いて決める', (_label, options, top) => {
    const map = mount(options);
    pinchOut(map);
    map.up(2, 200, 300);
    expect(map.scrollTo).toHaveBeenCalledWith({ left: 160, top, behavior: 'smooth' });
  });

  it('最後の倍率が描画される前に指を離しても、描画のあとに中央へ寄せる', () => {
    const map = mount();
    map.down(1, 100, 300);
    map.down(2, 300, 300);
    act(() => {
      map.hook.current.handlers.onPointerMove(map.event(2, 200, 300));
      map.hook.current.handlers.onPointerUp(map.event(2, 200, 300));
    });
    expect(scrollOf(map.el)).toEqual([160, 120]);
    expect(map.scrollTo).not.toHaveBeenCalled();
  });

  it('全体が収まらない倍率や、指を動かさずに離したときは、中央に寄せない', () => {
    const map = mount();
    pinchStart(map);
    map.up(1, 150, 300);
    map.up(2, 250, 300);
    pinchStart(map);
    map.move(2, 350, 300);
    map.up(2, 350, 300);
    expect(map.scrollTo).not.toHaveBeenCalled();
  });
});

describe('入れ物の寸法の変化（画面の回転など）', () => {
  it('見ていた場所を中央に保つ', () => {
    const map = mount();
    map.setZoom(2);
    map.scrollAt(200, 100);
    map.resize(800, 600);
    expect(map.hook.current.containerSize).toEqual({ w: 800, h: 600 });
    expect(scrollOf(map.el)).toEqual([400, 200]);
  });

  it('地図の全体が収まる倍率なら、中央に寄せ直す', () => {
    const map = mount();
    map.setZoom(0.8);
    map.resize(500, 600);
    expect(scrollOf(map.el)).toEqual([200, 150]);
  });

  it('下限が上がったら、倍率も引き上げる', () => {
    size.width = 800;
    size.height = 300;
    const map = mount();
    map.setZoom(0.5);
    map.resize(400, 600);
    expect(map.hook.current.zoom).toBe(0.8);
  });

  it('寸法が同じ通知では、何も変えない', () => {
    const map = mount();
    const before = map.hook.current.containerSize;
    map.scrollAt(30, 30);
    map.resize(400, 600);
    expect(map.hook.current.containerSize).toBe(before);
    expect(scrollOf(map.el)).toEqual([30, 30]);
  });

  it('寸法が 0 になる間と、そこから戻るときは、倍率と位置を変えない', () => {
    const map = mount();
    map.setZoom(2);
    map.scrollAt(30, 30);
    map.resize(0, 0);
    expect(map.hook.current.containerSize).toEqual({ w: 0, h: 0 });
    map.resize(800, 600);
    expect(map.hook.current.zoom).toBe(2);
    expect(scrollOf(map.el)).toEqual([30, 30]);
  });

  it('ピンチの途中で変わったら打ち切り、指を置き直すと再開する', async () => {
    const onTap = vi.fn();
    const map = mount({ onTap });
    map.down(1, 150, 300);
    map.down(2, 250, 300);
    map.resize(500, 600);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(1);
    map.up(1, 150, 300);
    map.up(2, 350, 300);
    await wait(1000);
    expect(onTap).not.toHaveBeenCalled();
    expect(map.scrollTo).not.toHaveBeenCalled();
    map.down(1, 150, 300);
    map.down(2, 250, 300);
    map.move(2, 350, 300);
    expect(map.hook.current.zoom).toBe(2);
  });

  it('ResizeObserver が無い環境でも、最初の寸法は測る', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    expect(mount().hook.current.containerSize).toEqual({ w: 400, h: 600 });
  });

  it('使い終わったら、監視をやめる', () => {
    const map = mount();
    map.unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });
});
