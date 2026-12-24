/**
 * 自由ラベル昇格候補の集計ロジック。
 *
 * Firestore の spots を全件走査し、定番の一覧（呼び出し側が渡す）に無いラベル（自由ラベル）のうち
 * 「使用スポット数 ≥ minSpotCount」のものを使用エリア数とともに集計する。
 * 全角と半角、大文字と小文字だけが違う語は、同じ語として数える。
 *
 * 役割: カタログへ昇格させる価値がある自由ラベルを管理画面 /admin/operations の
 * 「自由ラベル昇格候補」として提示する。昇格の目安は 3 スポット以上での使用。
 */

import { getRepositories } from '@/lib/data';
import { createLabelIndex, labelKey, mergeLabelCatalog } from '@/lib/labelCatalog';
import { readAddedLabels } from '@/lib/labelCatalogOperations';
import type { Spot, SpotLabelDefinition } from '@/lib/types';

export interface LabelPromotionCandidate {
  // 同じ語の書き方のうち、付いているスポットがいちばん多いもの。
  label: string;
  spotCount: number;
  // 使用エリアの id 集合。size を「使用エリア数」として表示し、size ≥ 2 を ★ マーク条件にする。
  areaIds: Set<string>;
}

export interface FetchLabelPromotionCandidatesOptions {
  // 表示閾値。既定は 3 スポット以上（カタログへ昇格させる目安）。
  minSpotCount?: number;
  // 上位 N 件のみ返す。UI でのスクロール量を抑えるため既定 20 件。
  limit?: number;
}

// 同じ語の集計の途中の値。spellingCounts は書き方ごとのスポット数。
interface LabelStats {
  spellingCounts: Map<string, number>;
  spotCount: number;
  areaIds: Set<string>;
}

/**
 * いちばん多い書き方を返す。同じ数なら文字コードの小さい方にする。
 * スポットを読んだ順で表示が変わらないようにするためで、英数字では半角が全角より、大文字が小文字より先になる。
 */
function mostUsedSpelling(spellingCounts: ReadonlyMap<string, number>): string {
  const [[spelling]] = [...spellingCounts].sort(
    ([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : 1)
  );
  return spelling;
}

/**
 * 内部で spots を走査して自由ラベルを集計する pure な実装。
 * Firestore アクセスを差し替えてテストできるよう、spots 配列を直接受け取る形に分離している。
 */
export function aggregateLabelPromotionCandidates(
  spots: ReadonlyArray<Spot>,
  labelCatalog: readonly SpotLabelDefinition[],
  options: FetchLabelPromotionCandidatesOptions = {}
): LabelPromotionCandidate[] {
  const minSpotCount = options.minSpotCount ?? 3;
  const limit = options.limit ?? 20;
  const catalogIndex = createLabelIndex(labelCatalog);

  // 比べる用のキーごとにまとめる。
  const stats = new Map<string, LabelStats>();
  for (const spot of spots) {
    // 1 つのスポットに同じ語が 2 つの書き方で付いていても、スポットは 1 か所と数える。
    const countedKeys = new Set<string>();
    for (const label of spot.labels) {
      if (catalogIndex.has(label)) continue;
      const key = labelKey(label);
      const entry =
        stats.get(key) ??
        { spellingCounts: new Map<string, number>(), spotCount: 0, areaIds: new Set<string>() };
      entry.spellingCounts.set(label, (entry.spellingCounts.get(label) ?? 0) + 1);
      if (!countedKeys.has(key)) {
        countedKeys.add(key);
        entry.spotCount += 1;
        entry.areaIds.add(spot.areaId);
      }
      stats.set(key, entry);
    }
  }

  return [...stats.values()]
    .filter((s) => s.spotCount >= minSpotCount)
    .map(({ spellingCounts, spotCount, areaIds }) => ({
      label: mostUsedSpelling(spellingCounts),
      spotCount,
      areaIds,
    }))
    .sort(
      (a, b) =>
        b.spotCount - a.spotCount ||
        b.areaIds.size - a.areaIds.size ||
        a.label.localeCompare(b.label)
    )
    .slice(0, limit);
}

/**
 * Firestore から spots を全件取得し、自由ラベル昇格候補を集計する。
 * 小規模（200 スポット程度）では全件取得で十分。1,000 件超で気になる場合は
 * `select('labels', 'areaId')` で projection を検討する。
 */
export async function fetchLabelPromotionCandidates(
  labelCatalog: readonly SpotLabelDefinition[],
  options: FetchLabelPromotionCandidatesOptions = {}
): Promise<LabelPromotionCandidate[]> {
  const spots = await getRepositories().spots.list();
  return aggregateLabelPromotionCandidates(spots, labelCatalog, options);
}

/**
 * 今の定番の一覧（コードの分と、管理画面で足した分）を読み、自由ラベル昇格候補を集計する。
 * 足した分とスポットのどちらかを読めなければ、例外を投げる。足した分が 0 個のときと同じに扱うと、
 * もう定番に足した語を候補に出し直してしまうため。失敗のログは、呼び出し側が出す。
 */
export async function loadLabelPromotionCandidates(
  options: FetchLabelPromotionCandidatesOptions = {}
): Promise<LabelPromotionCandidate[]> {
  const { items } = await readAddedLabels(getRepositories().labelCatalog);
  return fetchLabelPromotionCandidates(mergeLabelCatalog(items).catalog, options);
}
