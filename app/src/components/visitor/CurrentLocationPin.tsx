'use client';

/**
 * 現在地ピン。
 *
 *  - スポットピン（オレンジ）と区別するため製品の水色（brand-aqua）
 *  - 札の文字は濃い緑（brand-green）。白い文字では水色の地との比が足りない（4.5:1 未満）ため
 *  - 既存の点滅アニメ animate-pin-dot-blink（1.1s）を維持
 *  - ラベル: 直下に小さく「いま：{anchor.label}」
 */
import { useVisitorText } from './i18n/visitorTextContext';

const DOT_SIZE = 18;
const BORDER_WIDTH = 3;

interface Props {
  // 正規化座標（0.0〜1.0）
  x: number;
  y: number;
  // アンカー名（例「1Fインフォメーション」）
  label: string;
}

export default function CurrentLocationPin({ x, y, label }: Props) {
  const text = useVisitorText();
  return (
    <div
      className="absolute pointer-events-none"
      style={{
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        transform: 'translate(-50%, -50%)',
      }}
      // 外枠には role も aria-label も付けない。aria-label は画面の言語で読まれるので、英語の画面で
      // 日本語の名前が英語の発音になる。見える札の文字（前置き + lang="ja" の名前）をそのまま読ませ、
      // 名前を登録した日本語の発音で読み上げる
    >
      <span
        className="block rounded-full bg-brand-aqua shadow-lg animate-pin-dot-blink"
        style={{
          width: DOT_SIZE,
          height: DOT_SIZE,
          border: `${BORDER_WIDTH}px solid white`,
        }}
      />
      <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 px-1.5 py-0.5 bg-brand-aqua text-brand-green text-[10px] font-semibold rounded whitespace-nowrap shadow">
        {/* 前置きは画面の言語、名前は登録した日本語のまま（英語の画面でも日本語で読み上げる） */}
        {text.currentLocationBadgePrefix} <span lang="ja">{label}</span>
      </span>
    </div>
  );
}
