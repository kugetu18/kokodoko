/**
 * スポットに付けるラベルの「選ぶ・外す」の計算。
 *
 * どれも、渡された配列を書き換えずに次の配列を返す。変えるものが無いときは、渡された配列をそのまま返す。
 * 同じ語かどうかは比べる用のキーで決める（全角と半角、大文字と小文字だけが違う語は、同じ語）。
 * 返す文字は、付いていた文字・選んだ文字のままで、キーには置き換えない。
 */

import { labelKey } from '@/lib/labelCatalog';

/** 同じ語のラベルが、もう付いているか。 */
export function isLabelSelected(selected: string[], label: string): boolean {
  const key = labelKey(label);
  return selected.some((other) => labelKey(other) === key);
}

/** 自由ラベルを足す。空の入力と、同じ語がもう付いているときは、足さない。 */
export function addSelectedLabel(selected: string[], input: string): string[] {
  const label = input.trim();
  if (!label || isLabelSelected(selected, label)) return selected;
  return [...selected, label];
}

/**
 * 定番のラベルのボタンを押したときの次の配列。
 * 同じ語が付いていれば、書き方の違うものも含めて全部外す（残すと、押してもボタンが選択中のままになるため）。
 * 付いていなければ、ボタンの文字を末尾に足す。
 */
export function toggleSelectedLabel(selected: string[], label: string): string[] {
  if (!isLabelSelected(selected, label)) return addSelectedLabel(selected, label);
  const key = labelKey(label);
  return selected.filter((other) => labelKey(other) !== key);
}

/** 選択中チップの「×」を押したときの次の配列。押した 1 個だけを外し、書き方の違う同じ語は残す。 */
export function removeSelectedLabel(selected: string[], label: string): string[] {
  return selected.filter((other) => other !== label);
}
