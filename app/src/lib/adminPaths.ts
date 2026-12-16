/**
 * 管理画面の URL を組み立てる純粋な関数と定数。
 *
 * 運用画面（リンク元）とエリア編集画面（リンク先の id）の両方から使うため、どちらの部品にも属さない
 * この場所に置く。id の文字列を 1 か所に集めて、リンク先がずれないようにする。
 */

/** エリアの編集画面で、スポットの配置の節に付ける id（運用画面からのリンクの行き先）。 */
export const AREA_SPOTS_SECTION_ID = 'spots';

/**
 * エリアの編集画面の、スポットの配置の節への URL。
 * areaId はチャット API で英数字・`_`・`-` に限って受け付けた値だが、URL の区切りを作らないよう念のため符号化する。
 */
export function areaSpotsPath(areaId: string): string {
  return `/admin/areas/${encodeURIComponent(areaId)}#${AREA_SPOTS_SECTION_ID}`;
}
