/**
 * フックの試験で共有する道具（テストからだけ import する。アプリのコードからは使わない）。
 *
 * jsdom はレイアウトを持たず、matchMedia・ResizeObserver・pointer capture・scrollTo も無いので、偽物を用意する。
 * vi.stubGlobal の差し替えは、試験の設定で各試験のあとに自動で戻る。
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { vi } from 'vitest';

/** prefers-reduced-motion の偽物。change で OS の設定の切り替えを再現する。 */
export function stubMatchMedia(initial = false) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const matchMedia = vi.fn((media: string) => ({
    media,
    get matches() {
      return matches;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    matchMedia,
    listenerCount: () => listeners.size,
    change(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

/** 寸法と scrollTo を持つ、地図の入れ物の偽物。size を書き換えると、次の読み取りに反映される。 */
export function createScrollElement(size: { width: number; height: number }) {
  const el = document.createElement('div');
  const scrollTo = vi.fn();
  Object.defineProperties(el, {
    clientWidth: { get: () => size.width },
    clientHeight: { get: () => size.height },
    scrollTo: { value: scrollTo },
  });
  return { el, scrollTo };
}

/** ハンドラーに渡す pointer イベントの偽物。指定しない項目は、1 本目の指が原点を触った値にする。 */
export function pointerEvent(
  init: {
    pointerId?: number;
    pointerType?: 'touch' | 'mouse' | 'pen';
    button?: number;
    clientX?: number;
    clientY?: number;
    target?: unknown;
    currentTarget?: unknown;
  } = {},
): ReactPointerEvent<HTMLDivElement> {
  return {
    pointerId: 1,
    pointerType: 'touch',
    button: 0,
    clientX: 0,
    clientY: 0,
    target: null,
    currentTarget: null,
    ...init,
  } as unknown as ReactPointerEvent<HTMLDivElement>;
}
