'use client';

/**
 * 来館者画面のボトムシート。
 *
 *  - 3 スナップ: hidden(0) / peek(30vh) / expanded(65vh)
 *  - 中身は単一の children。peek では上部（件数・チップ・本文冒頭）が見え、下端を
 *    mask-image でフェードして「開けば続きが読める」と直感的に伝える。expanded で全文。
 *  - ヘッダに開閉ボタン（∧ stepOpen / ∨ stepClose）。ドラッグハンドルと併用できる。
 *  - hidden は「最小化」（検索結果は保持。破棄は SearchBar 側に集約）。
 *  - peek では内部スクロールを切り（overflow hidden）開閉はシート操作に一本化、
 *    expanded で内部スクロール可。
 *  - 詳細カード表示中はシート操作を無効化（disabled）
 *  - 展開状態に応じて影を強化 + ヘッダに backdrop-blur、aria-live で件数更新を通知
 *
 * 高さ管理:
 *  - 通常状態: state に応じた vh 単位の height + transition
 *  - ドラッグ中: draggingHeightPx を px で直接当て、transition を切る
 */
import type { ReactNode } from 'react';
import { SNAP_HEIGHT_VH, type UseBottomSheetResult } from './hooks/useBottomSheet';
import { useReducedMotion } from './hooks/useReducedMotion';
import { useVisitorText } from './i18n/visitorTextContext';

// peek 時に中身下端をフェードさせるマスク。「下に続きがある」と視覚的に伝える。
const PEEK_FADE_MASK = 'linear-gradient(to bottom, #000 72%, transparent 100%)';

interface Props {
  controller: UseBottomSheetResult;
  // シートの中身（件数・チップ・本文・citations をまとめた単一ツリー）。
  // peek では上部が見えて下端フェード、expanded で全体がスクロール表示される。
  children: ReactNode;
  // 詳細カード表示中などでシート操作を無効化したいときに true
  disabled?: boolean;
}

export default function AnswerSheet({ controller, children, disabled }: Props) {
  const { state, isDragging, draggingHeightPx, handleProps, stepOpen, stepClose } = controller;
  const text = useVisitorText();
  // モーション低減時はシートの高さトランジション（大きい要素の移動）を抑制する
  const reduced = useReducedMotion();

  // ドラッグ中は px 直接指定（transition を切る）、通常時は vh のスナップ高さ
  const heightStyle: React.CSSProperties =
    draggingHeightPx !== null
      ? { height: `${draggingHeightPx}px` }
      : { height: `${SNAP_HEIGHT_VH[state]}vh` };

  const visible = state !== 'hidden' || isDragging;
  // 影の深さを state に応じて切り替える（expanded ではマップから浮いて見えるよう深く）
  const shadowClass =
    state === 'expanded'
      ? 'shadow-[0_-16px_40px_rgba(0,0,0,0.14)]'
      : 'shadow-[0_-8px_24px_rgba(0,0,0,0.08)]';
  // peek 時のみ下端フェード。ドラッグ中は高さが動くのでフェードを外す。
  const fadeActive = state === 'peek' && !isDragging;

  return (
    <div
      className={`fixed left-0 right-0 bottom-0 z-30 bg-white rounded-t-2xl ${shadowClass} flex flex-col overflow-hidden ${
        visible ? '' : 'pointer-events-none'
      } ${isDragging || reduced ? '' : 'transition-[height,box-shadow] duration-300'}`}
      style={{
        ...heightStyle,
        // スナップ遷移のイージング（ZoomControls の押し上げと共通）
        transitionTimingFunction: 'cubic-bezier(0.32, 0.72, 0, 1)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
      aria-hidden={!visible}
      aria-expanded={state === 'expanded'}
    >
      {/* ヘッダ: 中央にドラッグつまみ、右に開閉ボタン（∧/∨）。
          高さは開閉ボタン（44px）に合わせ、つまみのドラッグ領域も同じ 44px 確保する。 */}
      <div className="relative w-full bg-white/80 backdrop-blur-sm">
        <div
          className="flex items-center justify-center h-11"
          // つまみ領域で上下ドラッグ → スナップ遷移。disabled 時はジェスチャ無効
          {...(disabled ? {} : handleProps)}
          role="separator"
          aria-orientation="horizontal"
          aria-label={text.sheetHandleLabel}
          style={{ touchAction: 'none', cursor: disabled ? 'default' : 'grab' }}
        >
          <span className="block h-1.5 w-12 rounded-full bg-gray-300" />
        </div>
        {/* 開閉ボタン: ∧ で一段開く / ∨ で一段閉じる（hidden = 最小化）。
            ドラッグ領域 div の兄弟なのでハンドルのジェスチャとは干渉しない。 */}
        {!disabled && (
          <div className="absolute inset-y-0 right-2 flex items-center gap-0.5">
            <SheetToggleButton
              direction="up"
              onClick={stepOpen}
              disabled={state === 'expanded'}
              label={text.openSheetLabel}
            />
            <SheetToggleButton
              direction="down"
              onClick={stepClose}
              disabled={state === 'hidden'}
              label={text.minimizeSheetLabel}
            />
          </div>
        )}
      </div>

      {/* 中身: peek は下端フェード + 内部スクロール無効、expanded はスクロール可 */}
      <div
        className={`flex-1 min-h-0 px-4 pb-4 space-y-3 ${
          state === 'expanded' ? 'overflow-y-auto' : 'overflow-hidden'
        }`}
        style={
          fadeActive
            ? { maskImage: PEEK_FADE_MASK, WebkitMaskImage: PEEK_FADE_MASK }
            : undefined
        }
        // 件数や生成中ステータスの変化を支援技術に通知（hidden 時は無効）
        aria-live={visible ? 'polite' : 'off'}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * ヘッダ右の開閉ボタン。direction で ∧（開く）/ ∨（閉じる）を切り替える。
 * 端のスナップ（expanded で開く / hidden で閉じる）では disabled。
 */
function SheetToggleButton({
  direction,
  onClick,
  disabled,
  label,
}: {
  direction: 'up' | 'down';
  onClick: () => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="w-11 h-11 inline-flex items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 active:scale-90 transition-transform disabled:opacity-30 disabled:cursor-not-allowed"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {direction === 'up' ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}
      </svg>
    </button>
  );
}

/**
 * 回答到着前のスケルトン。shimmer 演出（globals.css の .animate-shimmer）。
 * peek 状態でも視認できるよう、上部に行高さ程度の帯を 3 本だけ並べる。
 */
export function AnswerSkeleton() {
  const text = useVisitorText();
  return (
    <div className="space-y-3" aria-busy="true" aria-label={text.generatingLabel}>
      <div className="h-4 w-32 rounded animate-shimmer" />
      <div className="h-3 w-full rounded animate-shimmer" />
      <div className="h-3 w-5/6 rounded animate-shimmer" />
      <div className="h-3 w-2/3 rounded animate-shimmer" />
    </div>
  );
}
