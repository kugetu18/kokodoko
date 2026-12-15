import { SPOT_CATEGORIES } from '@/lib/types';

/** 自由ラベル（カタログに無いラベル）のチップに付けるバッジの文言。 */
export const FREE_LABEL_BADGE = '自由';

/** カタログ語の value セット（自由ラベル判定に使う）。 */
const CATALOG_VALUES = new Set(SPOT_CATEGORIES.map((c) => c.value));

/** カタログ語の value → ユーザー向け表示文字列。 */
const VALUE_TO_LABEL = new Map<string, string>(SPOT_CATEGORIES.map((c) => [c.value, c.label]));

export interface LabelChipView {
  isCatalog: boolean;
  /** チップに表示するラベル名。カタログに無い値は入力された文字列そのまま。 */
  display: string;
  /** ラベル名の前に出すバッジの文言。カタログのラベルには付けないので null。 */
  badge: string | null;
}

/** 選択中チップ 1 個ぶんの表示内容を返す。 */
export function getLabelChipView(value: string): LabelChipView {
  const isCatalog = CATALOG_VALUES.has(value);
  return {
    isCatalog,
    display: VALUE_TO_LABEL.get(value) ?? value,
    badge: isCatalog ? null : FREE_LABEL_BADGE,
  };
}
