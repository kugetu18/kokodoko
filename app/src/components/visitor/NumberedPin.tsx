'use client';

/**
 * 番号付きスポットピン。
 *
 *  - ティアドロップ型 SVG（既存 SpotPin を踏襲）、製品のオレンジ（brand-orange）・白縁
 *  - 中央に白丸 + 濃い緑の数字（① ② ③ … の代替として SVG <text> で数字描画）。
 *    オレンジの数字は白地との比が足りない（4.5:1 未満）ので、濃い緑（brand-green）にしている
 *  - 色は値を書かず Tailwind の fill-brand-* の class で付ける（値は globals.css にだけ置く決まり）。
 *    数字の書体は指定せず、親（来館者画面の font-brand）の書体を受け継ぐ
 *  - 番号は AI 応答の spots 配列の順序（インデックス + 1）と一致させる
 *  - 全ピンに SVG より広い 48×48 px の透明ヒット領域を被せ、双方向リンクの起点とする
 *    （詳細カードの開閉判定は親側 = 画像 or URL を持つときのみ）
 *  - 詳細あり（hasDetail=true）のピンは右上に小さな ⓘ サブバッジを重ねて、
 *    「タップすると詳細が開ける」ことを視覚的に予告する
 *  - 詳細なしのピンは SVG 自体を opacity 0.85 で控えめに描画し、主役（詳細あり）との視覚差をつける
 *  - 出現時に scale + fadeIn 150ms（globals.css の .animate-pin-appear）
 *  - チップタップ起因の `highlighted` フラグで 300ms の強発光を発火
 *    （同 id を連続タップしても再発火させるため、親側で React の key を更新する）
 *
 * 親 div は位置決め（translate(-50%, -100%)）のみを担い、出現スケールは
 * 内側のラッパー div で当てる（外側で translate と scale を合成すると競合する）。
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useVisitorText } from './i18n/visitorTextContext';

const PIN_WIDTH = 28;
const PIN_HEIGHT = 38;
const HIT_AREA = 48;

interface Props {
  // 正規化座標（0.0〜1.0）。マップ画像基準
  x: number;
  y: number;
  // 1-origin の表示番号
  number: number;
  // スポット名（aria-label とラベルチップに使用）
  label: string;
  // タップ通知を有効化（基本 true。透明ヒット領域を被せる）
  interactive: boolean;
  // 既存 isSpotLabelShown 判定の結果。マップ画像に名前印字済みなら false が来る
  showLabel: boolean;
  // 詳細カードを開けるスポット（画像 or URL あり）かどうか。
  // true: 右上に ⓘ サブバッジを表示。false: ピン本体を opacity で少し控えめに
  hasDetail?: boolean;
  // チップタップで 300ms 強発光させたいとき true。
  // 同 id への再ハイライトは親が key を更新して本コンポーネントを再マウントすることで発火させる。
  highlighted?: boolean;
  onSelect?: () => void;
}

export default function NumberedPin({
  x,
  y,
  number,
  label,
  interactive,
  showLabel,
  hasDetail,
  highlighted,
  onSelect,
}: Props) {
  const text = useVisitorText();
  // 二桁以上はフォントを少し縮めて中央に収める
  const fontSize = number >= 10 ? 8 : 10;
  return (
    <div
      className="absolute"
      style={{
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        // SVG の底中央（ピン先端）を指定座標に揃える
        transform: 'translate(-50%, -100%)',
      }}
      // 外枠の名前は、中にボタンが無いときだけ付ける。role が無い div の aria-label は読み上げソフトに
      // 無視されうるので img にする（中身は読み上げの対象外）。ボタンがあるときは、img にするとボタンが
      // 読み上げから隠れ、aria-label だけだと無視されうるので、外枠には何も付けない
      // （名前の札は lang="ja" のまま読ませ、日本語の名前を日本語の発音で読み上げる）
      {...(interactive ? {} : { role: 'img', 'aria-label': `${number}. ${label}` })}
    >
      <div
        className={`relative animate-pin-appear ${highlighted ? 'animate-pin-highlight' : ''}`}
        style={{
          width: PIN_WIDTH,
          height: PIN_HEIGHT,
          transformOrigin: 'bottom center',
        }}
      >
        <svg
          width={PIN_WIDTH}
          height={PIN_HEIGHT}
          viewBox="0 0 24 32"
          overflow="visible"
          // ボタンがあるときは、図の中の数字を別に読ませない（番号はボタンの名前に入っている）
          aria-hidden={interactive ? true : undefined}
          className="block drop-shadow pointer-events-none"
          style={{ opacity: hasDetail === false ? 0.85 : 1 }}
        >
          {/* ピン本体サイズは不変（viewBox 24×32）。右上 ⓘ サブバッジは overflow="visible" で
              viewBox 外（右上方向）に少しはみ出させる。親 div の clip は無いので OK */}
          <path
            d="M12 0 C5.4 0 0 5.4 0 12 C0 21 12 32 12 32 C12 32 24 21 24 12 C24 5.4 18.6 0 12 0 Z"
            className="fill-brand-orange"
            stroke="white"
            strokeWidth="2"
          />
          <circle cx="12" cy="12" r="7" fill="white" />
          <text
            x="12"
            y="15.5"
            textAnchor="middle"
            fontSize={fontSize}
            fontWeight="700"
            className="fill-brand-green"
          >
            {number}
          </text>
          {hasDetail && (
            // 右上 ⓘ サブバッジ: 詳細カードを開けるピンの予告。
            // 白縁の濃い緑の円 + 中央に白い "i"。ピン本体（オレンジ）と色を分けて視覚的に分離する
            <g aria-hidden="true">
              <circle
                cx="22"
                cy="2"
                r="4"
                className="fill-brand-green"
                stroke="white"
                strokeWidth="1.2"
              />
              <text
                x="22"
                y="4.3"
                textAnchor="middle"
                fontSize="5.5"
                fontWeight="700"
                fill="white"
                fontStyle="italic"
              >
                i
              </text>
            </g>
          )}
        </svg>
        {interactive && (
          // SVG より広い透明ヒット領域。SVG 中央にセンタリング配置
          <button
            type="button"
            // 親 useMapGesture のパン開始と干渉しないよう pointerdown はここで止める
            onPointerDown={(e: ReactPointerEvent) => e.stopPropagation()}
            onClick={onSelect}
            aria-label={text.pinDetailLabel(number, label)}
            className="absolute pointer-events-auto cursor-pointer rounded-full focus:outline-none"
            style={{
              left: PIN_WIDTH / 2,
              top: PIN_HEIGHT / 2,
              width: HIT_AREA,
              height: HIT_AREA,
              transform: 'translate(-50%, -50%)',
              background: 'transparent',
              border: 'none',
              padding: 0,
            }}
          />
        )}
        {showLabel && (
          // スポット名は登録した文字なので、日本語のまま
          <span
            lang="ja"
            className="absolute left-1/2 top-full mt-1 -translate-x-1/2 px-1 py-0.5 bg-white/90 border border-gray-200 rounded text-[10px] text-gray-800 whitespace-nowrap shadow-sm font-semibold pointer-events-none"
          >
            {label}
          </span>
        )}
      </div>
    </div>
  );
}
