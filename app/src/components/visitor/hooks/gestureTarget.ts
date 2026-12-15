/**
 * 地図の操作（パン・ピンチ・タップ・ダブルタップ）として扱わない「押せる要素」の判定。
 *
 * 拡大・縮小のボタンやピンは、地図のスクロール領域の子要素として置かれている。
 * そこで始まった pointerdown を地図側が受け取ると、次の誤動作が起きる。
 *  - 地図がポインターを取り込み（setPointerCapture）、マウスの click がボタンに届かなくなる
 *  - ボタンを素早く 2 回押すと、地図のダブルタップ（拡大）として扱われる
 *  - ボタンを 1 回押すと、地図の背景タップ（回答の欄を下げる）として扱われる
 * これを防ぐため、押せる要素の上で始まった操作は地図の操作に入れない。
 * 今後ボタンを足しても守られるよう、個別の要素ではなく要素の種類と目印の属性で判定する。
 */

// 押せる要素の種類。無効（disabled）のボタンも含める（押しても地図の操作にしないため）
export const MAP_GESTURE_IGNORE_ATTR = 'data-map-gesture-ignore';
const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'label',
  '[role="button"]',
  `[${MAP_GESTURE_IGNORE_ATTR}]`,
].join(',');

// DOM の Element のうち、この判定で使う部分だけ（node の試験で偽物を渡せるようにする）
interface ClosestCapable {
  closest(selector: string): unknown;
}

interface ContainsCapable {
  contains(other: unknown): boolean;
}

function canClosest(value: unknown): value is ClosestCapable {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { closest?: unknown }).closest === 'function'
  );
}

/**
 * pointerdown の対象が、地図の操作として扱わない押せる要素（またはその中身）かを返す。
 * 対象が文字ノードなど closest を持たないときは、その親要素で判定する。
 * 見つかった押せる要素が地図の領域の外（領域自身を包む祖先）なら、地図の操作として扱う。
 */
export function isMapGestureIgnoredTarget(target: unknown, container: ContainsCapable): boolean {
  const start = canClosest(target)
    ? target
    : (target as { parentElement?: unknown } | null)?.parentElement;
  if (!canClosest(start)) return false;
  const hit = start.closest(INTERACTIVE_SELECTOR);
  if (hit === null || hit === undefined) return false;
  return container.contains(hit) && hit !== container;
}
