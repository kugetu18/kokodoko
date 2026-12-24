import type { LabelIndex } from '@/lib/labelCatalog';

/** 自由ラベル（定番の一覧に無いラベル）のチップに付けるバッジの文言。 */
export const FREE_LABEL_BADGE = '自由';

export interface LabelChipView {
  isCatalog: boolean;
  /**
   * チップに表示するラベル名。定番かどうかによらず、スポットに付いている文字のまま。
   * 定番の方の書き方に直すと、実際に保存される文字と画面がずれる。
   */
  display: string;
  /** ラベル名の前に出すバッジの文言。定番のラベルには付けないので null。 */
  badge: string | null;
}

/** 選択中チップ 1 個ぶんの表示内容を返す。定番かどうかは、書き方の違いをそろえて判定する。 */
export function getLabelChipView(value: string, catalogIndex: LabelIndex): LabelChipView {
  const isCatalog = catalogIndex.has(value);
  return {
    isCatalog,
    display: value,
    badge: isCatalog ? null : FREE_LABEL_BADGE,
  };
}
