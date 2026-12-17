'use client';

/**
 * 来館者画面のズーム FAB。
 *
 *  - 画面右下フローティング（`position: fixed`）。マップ内 absolute だと scroll に追随してしまうため fixed を選択
 *  - 縦並びの +/- 2 ボタン
 *  - 1 タップで親（useMapGesture.zoomByFactor）が 1.25 倍 / 0.8 倍する（中心はコンテナ中央）
 *  - 押下フィードバック: `active:scale-95` + 対応端末では `navigator.vibrate(10)` のハプティクス
 *  - 上下限到達時は `disabled` で半透明化（zoom が `canZoomIn / canZoomOut` 判定で渡る）
 *  - 地図のスクロール領域の子要素なので、地図の操作（パン・タップ・ダブルタップ）に入らないよう
 *    外枠に目印の属性を付ける。無効のボタンの上で押しても、地図のダブルタップで拡大されないようにするため
 *  - SafeArea: `env(safe-area-inset-bottom)` に `bottomPx` を加算してホームインジケータと重ならない位置に置く
 *  - シート展開時は呼び出し側が `bottomPx` を増やして上に押し上げる想定
 */

import { useReducedMotion } from './hooks/useReducedMotion';
import { MAP_GESTURE_IGNORE_ATTR } from './hooks/gestureTarget';
import { useVisitorText } from './i18n/visitorTextContext';

interface Props {
  // FAB の bottom 位置を CSS 値で指定する（例: '24px' / 'calc(24px + 25vh)'）。
  // SafeArea は内部で `env(safe-area-inset-bottom)` を加算する。
  bottomCss: string;
  canZoomIn: boolean;
  canZoomOut: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

// ハプティクス（対応端末でのみ振動。10ms = 軽いタップ感）
function tapHaptic() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(10);
  }
}

export default function ZoomControls({ bottomCss, canZoomIn, canZoomOut, onZoomIn, onZoomOut }: Props) {
  // モーション低減時はシート追従の bottom トランジション（FAB が滑り上がる動き）を抑制する
  const reduced = useReducedMotion();
  const text = useVisitorText();
  return (
    <div
      {...{ [MAP_GESTURE_IGNORE_ATTR]: '' }}
      className={`fixed right-4 z-30 flex flex-col gap-1 select-none ${
        reduced ? '' : 'transition-[bottom] duration-300'
      }`}
      // SafeArea を bottom に加算（iOS のホームインジケータと FAB が重ならないように）。
      // シート遷移と同じイージングで FAB を押し上げる（シート展開中は FAB をシート上端まで押し上げる）
      style={{
        bottom: `calc(${bottomCss} + env(safe-area-inset-bottom))`,
        transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)',
      }}
    >
      <FabButton
        ariaLabel={text.zoomInLabel}
        disabled={!canZoomIn}
        onClick={() => {
          tapHaptic();
          onZoomIn();
        }}
      >
        {/* + 記号は SVG にして拡大時のドット潰れを防ぐ */}
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 4v12 M4 10h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </FabButton>
      <FabButton
        ariaLabel={text.zoomOutLabel}
        disabled={!canZoomOut}
        onClick={() => {
          tapHaptic();
          onZoomOut();
        }}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4 10h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </FabButton>
    </div>
  );
}

interface FabButtonProps {
  ariaLabel: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

function FabButton({ ariaLabel, disabled, onClick, children }: FabButtonProps) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      // 押下時の active:scale-95 で「触ったぞ」のフィードバック。reduced-motion 環境ではユーザーエージェントが緩めてくれる
      className="w-10 h-10 rounded-full bg-white/95 backdrop-blur-sm shadow-md ring-1 ring-black/5 flex items-center justify-center text-gray-700 active:scale-95 transition-transform disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-orange-400"
    >
      {children}
    </button>
  );
}
