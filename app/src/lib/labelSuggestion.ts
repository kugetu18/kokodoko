/**
 * 自由ラベル昇格候補の集計ロジック。
 *
 * Firestore の spots を全件走査し、カタログに無いラベル（自由ラベル）のうち
 * 「使用スポット数 ≥ minSpotCount」のものを使用エリア数とともに集計する。
 *
 * 役割: カタログへ昇格させる価値がある自由ラベルを管理画面 /admin/operations の
 * 「自由ラベル昇格候補」として提示する。昇格の目安は 3 スポット以上での使用。
 */

import { getRepositories } from '@/lib/data';
import { SPOT_CATEGORIES, type Spot } from '@/lib/types';

export interface LabelPromotionCandidate {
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

/**
 * 内部で spots を走査して自由ラベルを集計する pure な実装。
 * Firestore アクセスを差し替えてテストできるよう、spots 配列を直接受け取る形に分離している。
 */
export function aggregateLabelPromotionCandidates(
  spots: ReadonlyArray<Spot>,
  options: FetchLabelPromotionCandidatesOptions = {}
): LabelPromotionCandidate[] {
  const minSpotCount = options.minSpotCount ?? 3;
  const limit = options.limit ?? 20;
  const catalogValues = new Set(SPOT_CATEGORIES.map((c) => c.value));

  const stats = new Map<string, LabelPromotionCandidate>();
  for (const spot of spots) {
    for (const label of spot.labels) {
      if (catalogValues.has(label)) continue;
      const entry =
        stats.get(label) ?? { label, spotCount: 0, areaIds: new Set<string>() };
      entry.spotCount += 1;
      entry.areaIds.add(spot.areaId);
      stats.set(label, entry);
    }
  }

  return [...stats.values()]
    .filter((s) => s.spotCount >= minSpotCount)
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
  options: FetchLabelPromotionCandidatesOptions = {}
): Promise<LabelPromotionCandidate[]> {
  const spots = await getRepositories().spots.list();
  return aggregateLabelPromotionCandidates(spots, options);
}
