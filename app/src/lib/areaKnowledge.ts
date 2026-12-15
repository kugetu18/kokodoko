// エリア別ナレッジ機能の共通定数。
// 「全エリア横断ナレッジ」を予約値 `_global` で表現するため、保存する値（Firestore と索引の areaId）と
// 検索の絞り込み（Vertex アダプタは lib/search/vertexFilter.ts、メモリ版は lib/search/memory.ts）を
// 同じ定数で揃える。

/**
 * 全エリア横断ナレッジを表す予約 areaId。
 * 検索の絞り込みで「指定エリア + `_global`」の形で組み合わせるため、
 * 既存スポット ID（`spot_xxx` / UUID 風）と衝突しないよう `_` プレフィックスを使う。
 */
export const GLOBAL_AREA_ID = '_global' as const;
