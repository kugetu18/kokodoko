// マップ座標まわりの純粋計算（距離・画像上の領域語・同名スポット向けの位置の手がかり）。
import type { AnchorPoint, Position, Spot } from '@/lib/types';
import type { HydratedSpotPayload } from './types';

// 中央付近とみなす正規化座標の許容幅（座標フォールバック時の中立帯）。
export const HINT_CENTER_BAND = 0.15;

/**
 * マップ画像上の領域語を導出（上側 / 下側 / 左側 / 右側 / 中央付近の組み合わせ）。
 * 画像座標として事実上正しい相対語のみを使い、実方位など虚偽になり得る表現は使わない。
 */
export function deriveImageRegion(position: Position): string {
  const vertical =
    position.y < 0.5 - HINT_CENTER_BAND
      ? 'マップ上側'
      : position.y > 0.5 + HINT_CENTER_BAND
      ? 'マップ下側'
      : '';
  const horizontal =
    position.x < 0.5 - HINT_CENTER_BAND
      ? 'マップ左側'
      : position.x > 0.5 + HINT_CENTER_BAND
      ? 'マップ右側'
      : '';
  const combined = [vertical, horizontal].filter(Boolean).join('・');
  return combined || 'マップ中央付近';
}

/**
 * 同名スポットの区別用に、スポット位置から人間可読の「位置の手がかり」を 1 つ導出する。
 *  - 優先: エリア内で最も近い QR アンカーのラベル（運用者が「1F正面入口」等の自然名を付与済み）
 *  - フォールバック（アンカーが 1 件も無いエリアのみ）: deriveImageRegion のマップ領域語
 *
 * 戻り値は AI 入力にしか乗らず、ピン採否（id 照合）には一切影響しない。
 */
export function deriveLocationHint(position: Position, anchors: AnchorPoint[]): string {
  if (anchors.length > 0) {
    let best = anchors[0];
    let bestDistance = computeDistance(position, anchors[0].position);
    for (const a of anchors.slice(1)) {
      const d = computeDistance(position, a.position);
      if (d < bestDistance) {
        bestDistance = d;
        best = a;
      }
    }
    return `${best.label}の近く`;
  }
  return deriveImageRegion(position);
}

/**
 * 結果集合内で name が重複するスポットにだけ locationHint を付与する。
 *
 * 二段構え（同一最寄りアンカーへの集中で一次ヒントが衝突する穴をふさぐ）:
 *  1) 同名（2 件以上）に最寄りアンカー名ベースの「一次ヒント」を付与
 *  2) 同名スポットが同じアンカー最寄りで一次ヒントまで衝突した群を検出し、
 *     マップ画像領域語の suffix で更に分離（例「タウンセンターの近く（マップ上側）」）。
 *     群内の領域語が全て同一（真に同一箇所に集中）なら suffix を付けず一次ヒントのまま残し、
 *     嘘の区別を作らない（AI には「付近に複数」と正直に言わせる）。
 *
 * 戻り値の locationHint は AI 入力にしか乗らず、ピン採否には一切影響しない（不変条件）。
 */
export function attachLocationHints(
  payloads: HydratedSpotPayload[],
  spotById: Map<string, Spot>,
  anchors: AnchorPoint[]
): HydratedSpotPayload[] {
  const nameCount = new Map<string, number>();
  for (const p of payloads) {
    nameCount.set(p.name, (nameCount.get(p.name) ?? 0) + 1);
  }

  interface EnrichedPayload {
    payload: HydratedSpotPayload;
    position?: Position;
    primaryHint?: string;
  }
  const enriched: EnrichedPayload[] = payloads.map((p) => {
    if ((nameCount.get(p.name) ?? 0) < 2) return { payload: p };
    const spot = spotById.get(p.id);
    if (!spot) return { payload: p };
    return {
      payload: p,
      position: spot.position,
      primaryHint: deriveLocationHint(spot.position, anchors),
    };
  });

  const groupKey = (name: string, hint: string): string => JSON.stringify([name, hint]);
  const groupSize = new Map<string, number>();
  const groupRegions = new Map<string, Set<string>>();
  for (const e of enriched) {
    if (!e.primaryHint || !e.position) continue;
    const key = groupKey(e.payload.name, e.primaryHint);
    groupSize.set(key, (groupSize.get(key) ?? 0) + 1);
    const set = groupRegions.get(key) ?? new Set<string>();
    set.add(deriveImageRegion(e.position));
    groupRegions.set(key, set);
  }

  return enriched.map((e) => {
    if (!e.primaryHint || !e.position) return e.payload;
    const key = groupKey(e.payload.name, e.primaryHint);
    const colliding = (groupSize.get(key) ?? 0) >= 2;
    const regionsVary = (groupRegions.get(key)?.size ?? 0) >= 2;
    const hint =
      colliding && regionsVary
        ? `${e.primaryHint}(${deriveImageRegion(e.position)})`
        : e.primaryHint;
    return { ...e.payload, locationHint: hint };
  });
}

export function computeDistance(a: Position, b: Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Number(Math.sqrt(dx * dx + dy * dy).toFixed(4));
}
