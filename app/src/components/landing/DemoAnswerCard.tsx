/**
 * 動く見本の回答のカード（見た目だけの複製）。
 *
 * 来館者画面の回答欄の部品は、画面の下に固定され、引っぱって開閉する制御を持つ。番号のチップも本物のボタンで、
 * 押すと振動し、強調すると scrollIntoView でページごと動く。そのため見た目だけを写し、div と span だけで作る。
 * 押せる要素は置かない。
 */
import styles from './landing.module.css';

interface Props {
  lead: string;
  lines: readonly string[];
  spots: readonly { number: number; label: string }[];
}

export default function DemoAnswerCard({ lead, lines, spots }: Props) {
  return (
    <div
      className={`${styles.answer} absolute inset-x-0 bottom-0 bg-white rounded-t-2xl shadow-[0_-4px_16px_rgba(8,60,36,0.18)]`}
    >
      {/* 引っぱるための取っ手（見た目だけ） */}
      <div className="flex items-center justify-center h-6">
        <span className="block h-1.5 w-10 rounded-full bg-gray-300" />
      </div>
      <div className="px-4 pb-4 space-y-2 text-brand-green">
        <p className="text-sm font-bold">{lead}</p>
        {lines.map((line) => (
          <p key={line} className="text-xs leading-relaxed">
            {line}
          </p>
        ))}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {spots.map((spot) => (
            <span
              key={spot.number}
              className="inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border border-orange-200 bg-white text-xs text-brand-green shadow-sm"
            >
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-brand-orange text-brand-green text-[10px] font-bold leading-none">
                {spot.number}
              </span>
              {spot.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
