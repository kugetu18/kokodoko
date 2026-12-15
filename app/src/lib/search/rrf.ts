/**
 * Reciprocal Rank Fusion（純関数）。
 *
 * 各リストでの順位 r（1 始まり）について Σ 1/(k + r) を足す。片方のリストにしか無い文書も候補に含める。
 * 同じリストに同じ docId が複数あれば、最初（上位）の 1 件だけを数える。
 * 並びは rrf の降順。同点は score（cosine を想定）の降順（score の無い文書は後ろ）、次に docId の昇順。
 * score は同点の並べ替えにだけ使う。複数のリストに score があれば最大値を使う。
 */

export const DEFAULT_RRF_K = 60;

export interface RankedItem {
  docId: string;
  /** 同点の並べ替えに使う値（hybrid では cosine）。 */
  score?: number;
}

export interface FusedItem {
  docId: string;
  rrf: number;
  /** lists と同じ並びで、そのリストでの順位（1 始まり）。無ければ undefined。 */
  ranks: Array<number | undefined>;
  score?: number;
}

export function reciprocalRankFusion(
  lists: ReadonlyArray<ReadonlyArray<RankedItem>>,
  k: number = DEFAULT_RRF_K,
): FusedItem[] {
  const fused = new Map<string, FusedItem>();
  lists.forEach((list, listIndex) => {
    const seen = new Set<string>();
    let rank = 0;
    for (const item of list) {
      if (seen.has(item.docId)) continue;
      seen.add(item.docId);
      rank++;
      let entry = fused.get(item.docId);
      if (!entry) {
        entry = { docId: item.docId, rrf: 0, ranks: lists.map(() => undefined) };
        fused.set(item.docId, entry);
      }
      entry.rrf += 1 / (k + rank);
      entry.ranks[listIndex] = rank;
      if (item.score !== undefined && (entry.score === undefined || item.score > entry.score)) {
        entry.score = item.score;
      }
    }
  });
  return [...fused.values()].sort(compareFused);
}

function compareFused(a: FusedItem, b: FusedItem): number {
  if (a.rrf !== b.rrf) return b.rrf - a.rrf;
  const sa = a.score ?? Number.NEGATIVE_INFINITY;
  const sb = b.score ?? Number.NEGATIVE_INFINITY;
  if (sa !== sb) return sb - sa;
  return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
}
