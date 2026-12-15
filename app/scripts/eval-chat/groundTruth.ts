// 正解の生成。LLM は使わず、距離（app/src/lib/chat/geometry.ts の computeDistance）とラベル一致で決める。
import { computeDistance } from '@/lib/chat/geometry';
import type { AnchorPoint, Spot } from '@/lib/types';
import type { EvalQuestion } from './questions';

export interface Expectation {
  /** 'pins': 最寄り順の列 ordered がある。'accept': 許容集合。'none': ピンなしが正解。 */
  kind: 'pins' | 'accept' | 'none';
  /** 正解の列（最寄り順。名前指定なら 1 件）。 */
  ordered: string[];
  /** ordered[0]。無ければ null。 */
  expectedHead: string | null;
  /** 許容集合（曖昧な問題）。 */
  acceptable: string[];
}

export interface GroundTruthData {
  spots: readonly Spot[];
  anchors: readonly AnchorPoint[];
}

/** ラベル L を持つスポットを、アンカーからの距離の昇順に並べる（アンカーが無ければデータの順）。 */
export function orderedByDistance(
  spots: readonly Spot[],
  label: string,
  anchor: AnchorPoint | undefined,
): string[] {
  const matched = spots.filter((s) => s.labels.includes(label));
  if (!anchor) return matched.map((s) => s.id);
  return matched
    .map((s, i) => ({ id: s.id, d: computeDistance(s.position, anchor.position), i }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.id);
}

export function expectationFor(question: EvalQuestion, data: GroundTruthData): Expectation {
  const anchor = question.anchorId
    ? data.anchors.find((a) => a.id === question.anchorId)
    : undefined;
  if (question.anchorId && !anchor) {
    throw new Error(`アンカー ${question.anchorId} がデータにありません（問題 ${question.id}）`);
  }
  const target = question.target;
  switch (target.kind) {
    case 'label': {
      const ordered = orderedByDistance(data.spots, target.label, anchor);
      return { kind: 'pins', ordered, expectedHead: ordered[0] ?? null, acceptable: ordered };
    }
    case 'spot': {
      if (!data.spots.some((s) => s.id === target.spotId)) {
        throw new Error(`スポット ${target.spotId} がデータにありません（問題 ${question.id}）`);
      }
      return { kind: 'pins', ordered: [target.spotId], expectedHead: target.spotId, acceptable: [target.spotId] };
    }
    case 'accept': {
      const acceptable = data.spots
        .filter((s) => s.labels.some((l) => target.labels.includes(l)))
        .map((s) => s.id);
      return { kind: 'accept', ordered: [], expectedHead: null, acceptable };
    }
    case 'none':
      return { kind: 'none', ordered: [], expectedHead: null, acceptable: [] };
  }
}
