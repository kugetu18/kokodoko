'use client';

/**
 * 来館者画面の言語の切り替えボタン。上部のクリーム色の帯の、検索欄の右に置く。
 *
 *  - 切り替え先の言語を、その言語自身の名前で出す（日本語のときは「English」、英語のときは「日本語」）。国旗は使わない
 *  - 文字と読み上げは切り替え先の言語の辞書から引き、ボタンに切り替え先の言語の lang を付ける（読み上げの発音を合わせる）
 *  - 押せる範囲は 44px 四方以上。文字は白地に濃い緑（比 4.5:1 以上）。キーボードのフォーカスは青い輪で示す
 *  - 選んだ言語は保存しない（画面の中の状態だけ。開き直すと端末の言語に戻る）
 */
import { otherVisitorLocale } from './i18n/visitorLang';
import { VISITOR_TEXT, type VisitorLocale } from './i18n/visitorText';

interface Props {
  // 今の言語
  locale: VisitorLocale;
  // 切り替え先の言語を受け取る
  onChange: (next: VisitorLocale) => void;
  // 押せなくする（音声入力の録音中など）
  disabled?: boolean;
}

export default function LanguageSwitch({ locale, onChange, disabled }: Props) {
  const target = otherVisitorLocale(locale);
  const targetText = VISITOR_TEXT[target];
  return (
    <button
      type="button"
      lang={target}
      onClick={() => onChange(target)}
      disabled={disabled}
      aria-label={targetText.switchToLanguageLabel}
      className="shrink-0 min-w-[44px] h-11 px-3 inline-flex items-center justify-center rounded-full bg-white border-[1.5px] border-brand-green text-brand-green text-sm font-semibold whitespace-nowrap hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-cream disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {targetText.languageName}
    </button>
  );
}
