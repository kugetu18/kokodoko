/**
 * ラベルが何か所のスポットに付いているかを数える純粋な関数。
 */
import { labelKey } from '@/lib/labelCatalog';
import type { Spot } from '@/lib/types';

/**
 * 語ごとの、付いているスポットの数を返す。結果は比べる用のキー（labelKey）で引く。無ければ 0 か所。
 * 1 つのスポットに同じ語が 2 つの書き方で付いていても、1 か所と数える。
 */
export function countSpotsByLabelKey(spots: ReadonlyArray<Pick<Spot, 'labels'>>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { labels } of spots) {
    for (const key of new Set(labels.map(labelKey))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
