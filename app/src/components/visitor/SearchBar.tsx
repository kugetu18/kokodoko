'use client';

/**
 * 来館者画面の上部ヘッダ帯（クリーム色）に格納される検索バー。
 *
 * デザイン方針:
 *  - 帯（bg-brand-cream）が画面上部に常設され、その中央に白の角丸ピルを置く。
 *    白とクリーム色は見分けにくいので、ピルには濃い緑の縁（border）を付ける。
 *    縁を box-shadow にしないのは、検索中の青い枠（focus-within:ring、box-shadow）と重なると消えるため。
 *    SafeArea を上端パディングに取り込み、ノッチ環境でもピルが切れない。
 *  - 浮遊カードではなく、マップとは明確に分離した「ヘッダ領域」。これにより
 *    「マップ操作可能領域」と「検索領域」の境界がユーザーに伝わる。
 *
 * 機能仕様:
 *  - 入力モード: 虫めがね + プレースホルダー（「ここで検索」固定）+ マイク or × クリア
 *  - 結果モード: ← 戻る矢印 + 検索語エコー + × 完全クリア
 *  - 戻る矢印 → 入力モードへ復帰（前回の入力は消える）
 *  - × → 入力 / 結果ともに完全クリア
 *  - 音声入力は Web Speech API 未対応ブラウザではボタン自体を非表示
 *  - 音声入力の言語は画面の言語に合わせる（ja-JP / en-US）
 *  - 検索ピルの右に言語の切り替えボタン（LanguageSwitch）。録音中は押せなくする
 *    （録音中の言語と結果の扱いを単純にするため。押している間だけの録音なので、ふだんは重ならない）
 *
 * 送信導線:
 *  - Enter キーで submit（送信ボタンは sr-only で非表示・タブ順からも除外）
 *  - 音声入力結果は inputRef.focus() で入力欄にフォーカスを戻し、ユーザーが Enter 確定
 *    （いきなり送信せず、利用者の意図を 1 ステップ挟む）
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_MESSAGE_LENGTH } from '@/lib/chat/constants';
import { clampQuestion } from './clampQuestion';
import { useVoiceInput } from './hooks/useVoiceInput';
import type { VisitorLocale } from './i18n/visitorText';
import { useVisitorText } from './i18n/visitorTextContext';
import LanguageSwitch from './LanguageSwitch';

// 起動直後に「ここが検索バー」と気付かせるための虫めがねパルス時間。
// ユーザーが入力欄に触れた瞬間に停止し、しつこく光らせない。
const HINT_PULSE_DURATION_MS = 3000;

// 画面の言語ごとの、音声入力の認識言語
const SPEECH_LANG: Record<VisitorLocale, string> = { ja: 'ja-JP', en: 'en-US' };

interface Props {
  // 入力欄の値（コントロールド）
  value: string;
  onChange: (next: string) => void;
  // 送信（trim 済みテキストを渡す）
  onSubmit: (text: string) => void;
  // 結果モード表示用の検索語。null / 空文字なら入力モード
  resultQuery: string | null;
  // 結果モードの戻る矢印 → 入力モードへ復帰（履歴と入力をクリア）
  onBack: () => void;
  // × → 入力モードへ戻し、入力欄も含めて完全クリア
  onClear: () => void;
  // 送信中（応答待ち）。true の間は入力欄と送信を抑止
  busy?: boolean;
  // 画面の言語と、言語の切り替え（切り替えのボタンに渡す）
  locale: VisitorLocale;
  onLocaleChange: (next: VisitorLocale) => void;
}

export default function SearchBar({
  value,
  onChange,
  onSubmit,
  resultQuery,
  onBack,
  onClear,
  busy,
  locale,
  onLocaleChange,
}: Props) {
  const text = useVisitorText();
  const isResultMode = Boolean(resultQuery && resultQuery.length > 0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 起動 3 秒だけ虫めがねをパルスして「ここが入力欄」と注意を引く。
  // 結果モード（既に検索済み）では発火しない。ユーザーが入力欄に触れたら即停止。
  const [hintActive, setHintActive] = useState(!isResultMode);
  useEffect(() => {
    if (isResultMode) {
      setHintActive(false);
      return;
    }
    const id = window.setTimeout(() => setHintActive(false), HINT_PULSE_DURATION_MS);
    return () => window.clearTimeout(id);
  }, [isResultMode]);
  const dismissHint = () => {
    if (hintActive) setHintActive(false);
  };

  // 音声入力結果は入力欄に流し込み、ユーザーに Enter 確定させる。
  // 入力欄の maxLength はプログラムから入れる値には効かないので、サーバーの上限に切ってから入れる
  const voice = useVoiceInput({
    onResult: (transcript) => {
      onChange(clampQuestion(transcript));
      inputRef.current?.focus();
    },
    lang: SPEECH_LANG[locale],
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    onSubmit(trimmed);
  }

  return (
    // 画面上部のクリーム色の帯（ヘッダ）。通常フローで配置され、マップは帯の下から始まる。
    // 下端の薄い線は visitor.css の .visitor-header。
    // SafeArea（ノッチ）を上端パディングに加算し、ノッチ環境でピルが切れないようにする。
    <div
      className="visitor-header relative z-40 bg-brand-cream px-3 pb-2"
      style={{ paddingTop: 'calc(env(safe-area-inset-top) + 8px)' }}
    >
      {/* 検索ピル（伸び縮みする）と、右の言語の切り替えボタン（幅は固定） */}
      <div className="flex items-center gap-2">
        {/* 縁の 1.5px ×上下の分だけ py を減らし、ピルの高さを縁なしのときと同じに保つ */}
        <div className="flex-1 min-w-0 rounded-full bg-white border-[1.5px] border-brand-green flex items-center px-2 py-[4.5px] gap-1 focus-within:ring-2 focus-within:ring-blue-400/50 transition-shadow">
          {isResultMode ? (
            <ResultModeRow
              query={resultQuery as string}
              onBack={onBack}
              onClear={onClear}
            />
          ) : (
            <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-1">
              {/* 虫めがね（装飾）。起動 3 秒だけ青色 + パルスで「ここが入力欄」と気付かせる。 */}
              <span
                className={`shrink-0 w-8 h-8 inline-flex items-center justify-center ${
                  hintActive ? 'text-blue-600 animate-search-hint' : 'text-brand-green'
                }`}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M21 21l-4.3-4.3" />
                </svg>
              </span>
              <input
                ref={inputRef}
                type="text"
                value={value}
                onChange={(e) => {
                  dismissHint();
                  onChange(e.target.value);
                }}
                onFocus={dismissHint}
                placeholder={text.searchPlaceholder}
                disabled={busy}
                aria-label={text.searchInputLabel}
                enterKeyHint="search"
                // サーバーが受け付ける上限と同じ。超える質問は送っても 400 になるので、入力の時点で止める
                maxLength={MAX_MESSAGE_LENGTH}
                className="flex-1 min-w-0 bg-transparent outline-none text-sm placeholder-gray-500 disabled:opacity-50"
              />
              {/* 入力ありなら × クリア、なければマイク（対応環境のみ） */}
              {value.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    inputRef.current?.focus();
                  }}
                  className="shrink-0 w-9 h-9 inline-flex items-center justify-center text-brand-green hover:bg-gray-100 rounded-full"
                  aria-label={text.clearInputLabel}
                >
                  <IconClose />
                </button>
              ) : voice.isSupported ? (
                <MicButton
                  isRecording={voice.isRecording}
                  onStart={voice.start}
                  onStop={voice.stop}
                />
              ) : null}
              {/* Enter キーで submit させるための、視覚上は隠した送信ボタン */}
              <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
                {text.submitLabel}
              </button>
            </form>
          )}
        </div>
        <LanguageSwitch locale={locale} onChange={onLocaleChange} disabled={voice.isRecording} />
      </div>
    </div>
  );
}

function ResultModeRow({
  query,
  onBack,
  onClear,
}: {
  query: string;
  onBack: () => void;
  onClear: () => void;
}) {
  const text = useVisitorText();
  return (
    <div className="flex-1 flex items-center gap-1">
      <button
        type="button"
        onClick={onBack}
        className="shrink-0 w-9 h-9 inline-flex items-center justify-center text-brand-green hover:bg-gray-100 rounded-full"
        aria-label={text.closeResultsLabel}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <button
        type="button"
        onClick={onClear}
        className="flex-1 min-w-0 truncate px-1 text-sm text-left text-gray-900 bg-transparent border-none cursor-pointer focus:outline-none"
        aria-label={text.clearSearchAndReturnLabel}
      >
        {query}
      </button>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 w-9 h-9 inline-flex items-center justify-center text-brand-green hover:bg-gray-100 rounded-full"
        aria-label={text.clearSearchLabel}
      >
        <IconClose />
      </button>
    </div>
  );
}

/**
 * 押下中だけ録音するマイクボタン。
 * pointerdown/up に揃えることでマウス・タッチ・ペンを統一的に扱う。
 * ボタン外で離した場合（pointerleave 中の up を捕えそこねたケース）に備えて
 * pointercancel / leave でも stop を呼ぶ。
 */
function MicButton({
  isRecording,
  onStart,
  onStop,
}: {
  isRecording: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const text = useVisitorText();
  return (
    <button
      type="button"
      onPointerDown={(e) => {
        // ボタン自体に focus が乗ると input 側の blur が走るため抑止
        e.preventDefault();
        onStart();
      }}
      onPointerUp={() => onStop()}
      onPointerLeave={() => {
        if (isRecording) onStop();
      }}
      onPointerCancel={() => onStop()}
      className={`shrink-0 w-9 h-9 inline-flex items-center justify-center rounded-full ${
        isRecording
          ? 'bg-red-500 text-white animate-pulse'
          : 'text-brand-green hover:bg-gray-100'
      }`}
      aria-label={isRecording ? text.voiceRecordingLabel : text.voiceIdleLabel}
      aria-pressed={isRecording}
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="9" y="3" width="6" height="12" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0" />
        <path d="M12 18v3" />
      </svg>
    </button>
  );
}

function IconClose() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M6 18L18 6" />
    </svg>
  );
}
