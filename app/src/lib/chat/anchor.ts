// 来館者の現在地（リクエストの anchor）とエリアの QR アンカー（AnchorPoint）の照合。純粋関数のみ。
import type { AnchorPoint } from '@/lib/types';
import type { AnchorContext } from './types';

/**
 * リクエストの anchor.id の最大文字数。生成される ID は `anchor_` に英数字を続けた 20 文字程度なので、
 * 十分な余裕を持たせつつ、照合の前に極端に長い値を捨てる。
 */
export const MAX_ANCHOR_ID_LENGTH = 64;

/**
 * リクエストの anchor から識別子（id）だけを取り出す。
 * オブジェクトでない・id が文字列でない・空・長すぎるときは null（現在地なしとして扱う）。
 */
export function readAnchorId(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { id } = raw as { id?: unknown };
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ANCHOR_ID_LENGTH) return null;
  return id;
}

/**
 * リクエストの anchor を、サーバーが読み込んだエリアのアンカーと id で照合し、
 * 一致したアンカーの label と position（サーバー側の値）だけを返す。
 *
 * クライアントが送った label・position などは LLM への指示文に入れないため一切使わない。
 * 本文は検証前の値なので型を問わず受け取り、不正な値や一致しない id は例外にせず undefined（現在地なし）を返す。
 */
export function resolveAnchor(
  raw: unknown,
  areaAnchors: readonly AnchorPoint[],
): AnchorContext | undefined {
  const id = readAnchorId(raw);
  if (id === null) return undefined;
  const found = areaAnchors.find((a) => a.id === id);
  if (!found) return undefined;
  return { label: found.label, position: { x: found.position.x, y: found.position.y } };
}
