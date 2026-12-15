'use client';

/**
 * 来館者画面のボトムシート制御フック。
 *
 *  - 3 スナップ: hidden(0) / peek(30vh) / expanded(65vh)
 *  - hidden は「最小化」状態（検索結果は保持し、復活ピルで戻せる）。検索結果の破棄は
 *    SearchBar 側に集約し、シート操作はすべて最小化方向（開く / 閉じる）に限定する。
 *  - 開閉ボタン（AnswerSheet ヘッダ）から stepOpen / stepClose で隣接スナップへ移動
 *  - ドラッグハンドルからの上下ジェスチャでも状態遷移できる（ボタンと併用）
 *  - スナップアニメ: cubic-bezier(0.32, 0.72, 0, 1) 300ms（呼び出し側で transition 適用）
 *  - 検索送信時に hidden → peek 自動上昇（外部から open() を呼ぶ）
 *  - マップ背景タップで peek にスナップ（外部から snapTo('peek') を呼ぶ）
 *
 * このフックは「現在の状態」と「ドラッグ中の生の高さ(px)」を返す。
 * 高さの算出は呼び出し側（AnswerSheet）が決め、CSS の transition と組み合わせる。
 */
import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { vhToPx } from './mapGeometry';

export type SheetState = 'hidden' | 'peek' | 'expanded';

// 各スナップの高さ（vh 単位）。AnswerSheet と useBottomSheet で共通に使う。
// peek は本文の冒頭チラ見せ分を確保するため 30vh。
export const SNAP_HEIGHT_VH: Record<SheetState, number> = {
  hidden: 0,
  peek: 30,
  expanded: 65,
};

// 開閉の段階順序。stepOpen / stepClose で隣接スナップへ移動する。
const STATE_ORDER: SheetState[] = ['hidden', 'peek', 'expanded'];

export interface UseBottomSheetResult {
  state: SheetState;
  // hidden → peek（ただし既に peek/expanded のときは現状維持）
  open: () => void;
  // 完全に閉じる（× ボタンなど）
  close: () => void;
  // 任意の状態へスナップ（マップ背景タップ → peek 等）
  snapTo: (next: SheetState) => void;
  // 一段開く（hidden→peek→expanded）。開閉ボタンの ∧ 用
  stepOpen: () => void;
  // 一段閉じる（expanded→peek→hidden）。開閉ボタンの ∨ 用。hidden は「最小化」
  stepClose: () => void;
  // ドラッグ中の生の高さ（px）。null のときは state に従う。
  // AnswerSheet 側でこの値が非 null のときは transition を無効化し直接 height を当てる。
  draggingHeightPx: number | null;
  isDragging: boolean;
  // ドラッグハンドル要素に展開する handler 群
  handleProps: {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => void;
  };
}

interface DragStart {
  pointerId: number;
  startY: number;
  startHeightPx: number;
}

export function useBottomSheet(initial: SheetState = 'hidden'): UseBottomSheetResult {
  const [state, setState] = useState<SheetState>(initial);
  const [isDragging, setIsDragging] = useState(false);
  const [draggingHeightPx, setDraggingHeightPx] = useState<number | null>(null);
  const dragStartRef = useRef<DragStart | null>(null);

  const open = useCallback(() => {
    setState((prev) => (prev === 'hidden' ? 'peek' : prev));
  }, []);

  const close = useCallback(() => {
    setState('hidden');
  }, []);

  const snapTo = useCallback((next: SheetState) => {
    setState(next);
  }, []);

  // 一段開く / 閉じる。STATE_ORDER の隣へ移動し、両端ではそれ以上動かない。
  const stepOpen = useCallback(() => {
    setState((prev) => STATE_ORDER[Math.min(STATE_ORDER.indexOf(prev) + 1, STATE_ORDER.length - 1)]);
  }, []);

  const stepClose = useCallback(() => {
    setState((prev) => STATE_ORDER[Math.max(STATE_ORDER.indexOf(prev) - 1, 0)]);
  }, []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const startHeightPx = vhToPx(SNAP_HEIGHT_VH[state]);
      dragStartRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startHeightPx,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // capture 取得失敗は無視
      }
      setIsDragging(true);
      setDraggingHeightPx(startHeightPx);
    },
    [state]
  );

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    if (drag.pointerId !== e.pointerId) return;
    // 下にドラッグするとシートは縮む（startHeight からの差分）
    const deltaY = e.clientY - drag.startY;
    const maxHeight = vhToPx(SNAP_HEIGHT_VH.expanded);
    const next = clamp(drag.startHeightPx - deltaY, 0, maxHeight);
    setDraggingHeightPx(next);
  }, []);

  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    if (drag.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // capture が既に外れていれば無視
    }
    const finalHeight = draggingHeightPx ?? drag.startHeightPx;
    setState(nearestSnap(finalHeight));
    dragStartRef.current = null;
    setIsDragging(false);
    setDraggingHeightPx(null);
  }, [draggingHeightPx]);

  return {
    state,
    open,
    close,
    snapTo,
    stepOpen,
    stepClose,
    draggingHeightPx,
    isDragging,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
  };
}

function nearestSnap(heightPx: number): SheetState {
  // 3 スナップそれぞれの px 高さとの距離を取り、最も近いものを採用
  const candidates: SheetState[] = ['hidden', 'peek', 'expanded'];
  let best: SheetState = 'hidden';
  let bestDiff = Infinity;
  for (const s of candidates) {
    const diff = Math.abs(vhToPx(SNAP_HEIGHT_VH[s]) - heightPx);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = s;
    }
  }
  return best;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
