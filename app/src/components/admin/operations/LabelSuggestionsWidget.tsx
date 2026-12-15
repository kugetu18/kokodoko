/**
 * 運用モニタリング画面の「自由ラベル昇格候補」ウィジェット。
 *
 * 表示項目：
 *   - 自由ラベル名 / 使用スポット数 / 使用エリア数
 *   - 使用エリア数 ≥ 2 のラベルに ★ マークを付与（複数エリア = 昇格優先）
 *   - データが無いときは「現在の候補はありません」を表示
 *
 * ロジック本体は src/lib/labelSuggestion.ts。Server Component から候補配列を受け取って
 * 描画だけ担当するため pure な表示コンポーネントとして実装する。
 */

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
        <h2 className="font-semibold">① 自由ラベル昇格候補</h2>
        <p className="text-xs text-gray-500 mt-1">
          カタログ外のラベルで 3 スポット以上に付与されているもの。★ は複数エリアで使用（昇格優先）。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-gray-500">現在の候補はありません。</p>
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
                  {c.spotCount} spots / {c.areaIds.size}{' '}
                  {c.areaIds.size === 1 ? 'area' : 'areas'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
