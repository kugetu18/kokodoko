/**
 * 運用モニタリング画面の「よく使われている自由ラベル」ウィジェット。
 *
 * 表示項目：
 *   - 自由ラベル名 / 使用スポット数 / 使用エリア数
 *   - 使用エリア数 ≥ 2 のラベルに ★ マークを付与（複数エリアで使われているもの）
 *   - 各行の「定番に足す」リンク（名前が入った状態で、定番のラベルの画面のフォームを開く。タブは管理者が選ぶ）
 *   - データが無いときは「3 か所以上で使われている自由ラベルはありません」を表示
 *
 * ロジック本体は src/lib/labelSuggestion.ts。Server Component から候補配列を受け取って
 * 描画だけ担当するため pure な表示コンポーネントとして実装する。
 */

import Link from 'next/link';
import { addLabelPath } from '@/lib/adminPaths';
import type { LabelPromotionCandidate } from '@/lib/labelSuggestion';

interface Props {
  candidates: ReadonlyArray<LabelPromotionCandidate>;
  // データ取得失敗時のフォールバック表示用。null/undefined なら通常表示。
  errorMessage?: string | null;
}

export default function LabelSuggestionsWidget({ candidates, errorMessage }: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">① よく使われている自由ラベル</h2>
        <p className="text-xs text-gray-500 mt-1">
          定番のラベルに無い自由ラベルのうち、3 か所以上のスポットに付いているものです。★ は 2 つ以上のエリアで使われているもの。「定番に足す」を押すと、名前が入った状態で、定番のラベルを足す画面が開きます。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-gray-500">3 か所以上で使われている自由ラベルはありません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {candidates.map((c) => {
            const isMultiArea = c.areaIds.size >= 2;
            return (
              <li
                key={c.label}
                className="flex items-center gap-2 py-1.5 text-sm"
              >
                <span
                  className="w-4 text-amber-500"
                  aria-label={isMultiArea ? '複数エリアで使用' : ''}
                >
                  {isMultiArea ? '★' : ''}
                </span>
                <span className="flex-1 font-medium">{c.label}</span>
                <span className="text-xs text-gray-500 whitespace-nowrap">
                  スポット {c.spotCount} か所・エリア {c.areaIds.size} か所
                </span>
                {/* リンクの文言はどの行も同じなので、読み上げ用にラベル名を含める。 */}
                <Link
                  href={addLabelPath(c.label)}
                  aria-label={`「${c.label}」を定番に足す`}
                  className="text-xs text-blue-600 hover:underline whitespace-nowrap"
                >
                  定番に足す
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
