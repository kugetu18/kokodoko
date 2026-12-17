'use client';

/**
 * 番号付きスポットチップ。
 *
 *  - 左に NumberedPin と同じ番号バッジ（製品のオレンジに濃い緑の数字）、右にスポット名。
 *    白い数字ではオレンジの地との比が足りない（4.5:1 未満）ので、数字は濃い緑にしている
 *  - タップで親に onSelect を通知（マップ pan + ピン強発光のみ。詳細カードは開かない）
 *  - 詳細カードを開けるスポット（画像 or URL あり）は、ラベル右に ⓘ マークを添えて
 *    「ピンをタップすると詳細が開ける」ことをチップ上でも予告する
 *  - 詳細を持たないスポットでも、ピンとの視覚的同一性を保つため同じ番号バッジで並べる
 *  - ピンタップ起因の `highlighted` フラグで 700ms の背景フラッシュを発火し、
 *    自身を `scrollIntoView({ block: 'nearest', inline: 'center' })` で可視位置へ自動スクロールさせる
 *  - 同 id への再ハイライトは親が React の key を更新して再マウントさせる（NumberedPin と同じ流儀）
 *  - タップ時に `navigator.vibrate(10)` で軽いハプティクス（対応端末のみ）
 */
import { useEffect, useRef } from 'react';
import { prefersReducedMotion } from './hooks/useReducedMotion';
import { useVisitorText } from './i18n/visitorTextContext';

interface Props {
  number: number;
  label: string;
  // 詳細カードを開けるスポット（画像 or URL あり）かどうか。true でラベル右に ⓘ を添える
  hasDetail?: boolean;
  highlighted?: boolean;
  onSelect: () => void;
}

export default function SpotChip({ number, label, hasDetail, highlighted, onSelect }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const text = useVisitorText();

  // ハイライト発火（= ピンタップ）時に自身を可視領域までスクロール。
  // ボトムシート内のチップ列が横スクロールでも縦スクロールでも追従できるよう block/inline 両方指定。
  useEffect(() => {
    if (!highlighted) return;
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'center',
    });
  }, [highlighted]);

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => {
        // 対応端末では軽い振動。未対応端末では何もしない
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(10);
        }
        onSelect();
      }}
      className={`inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border border-orange-200 bg-white text-xs font-medium text-gray-800 shadow-sm hover:bg-orange-50 active:scale-95 focus:outline-none focus:ring-2 focus:ring-orange-400 transition-[transform,background-color,box-shadow] ${
        highlighted ? 'animate-chip-highlight' : ''
      }`}
      aria-label={text.spotChipLabel(number, label, Boolean(hasDetail))}
    >
      <span
        className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-brand-orange text-brand-green text-[10px] font-bold leading-none"
        aria-hidden="true"
      >
        {number}
      </span>
      {/* スポット名は登録した文字なので、日本語のまま */}
      <span className="truncate max-w-[12rem]" lang="ja">
        {label}
      </span>
      {hasDetail && (
        // 詳細カードを開けるスポットの予告マーカー。NumberedPin の右上 ⓘ サブバッジと同じ濃い緑の地に白
        <span
          className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-brand-green text-white text-[8px] font-bold italic leading-none -ml-0.5"
          aria-hidden="true"
        >
          i
        </span>
      )}
    </button>
  );
}
