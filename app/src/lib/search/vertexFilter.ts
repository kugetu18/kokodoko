/**
 * Vertex AI Search のフィルタ文字列（`structData.areaId` での絞り込み）。
 * Vertex アダプタの内部でだけ使う。絞り込みの意味（指定エリア＋横断）は KnowledgeQuery の契約。
 */
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';

/**
 * - areaId 指定あり: 該当エリア + 横断ナレッジを許可（`areaId: ANY("<areaId>","_global")`）
 * - areaId 未指定（空文字を含む）: filter なし（全件が対象）
 *
 * 注意: データストアのスキーマで `structData.areaId` が Filterable でないと、この filter は効かず全件に当たる。
 */
export function buildAreaFilter(areaId?: string): string | undefined {
  if (!areaId) return undefined;
  // ダブルクォートとバックスラッシュをエスケープする（値の混入に備える）。
  const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const safeAreaId = escape(areaId);
  const safeGlobal = escape(GLOBAL_AREA_ID);
  return `areaId: ANY("${safeAreaId}","${safeGlobal}")`;
}
