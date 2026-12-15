/**
 * 動く見本の検索欄（見た目だけの複製）。
 *
 * 来館者画面の検索欄の部品は、本物のフォーム・入力欄・マイクのボタンを持つので、飾りに使うと入力できてしまい、
 * マイクの許可を求めることもある。そこで見た目（クラスの組み合わせ）だけを写し、span と div だけで作る。
 * 押せる要素は置かない。
 */
import type { CSSProperties } from 'react';
import styles from './landing.module.css';

export default function DemoSearchPill({ question }: { question: string }) {
  // 1 文字ずつ出す幅と段の数を、質問の文字数から決める（CSS の --demo-chars が受け取る）
  const typedStyle = { '--demo-chars': question.length } as CSSProperties;
  return (
    <div className="bg-brand-cream px-3 pb-2 pt-3 border-b border-gray-200">
      <div className="rounded-full bg-white border-[1.5px] border-brand-green flex items-center px-2 py-[4.5px] gap-1">
        <span className="shrink-0 w-8 h-8 inline-flex items-center justify-center text-brand-green">
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.3-4.3" />
          </svg>
        </span>
        <span className="flex-1 min-w-0 text-sm text-brand-green leading-8 whitespace-nowrap">
          <span className={styles.typed} style={typedStyle}>
            {question}
          </span>
          <span className={styles.caret} />
        </span>
      </div>
    </div>
  );
}
