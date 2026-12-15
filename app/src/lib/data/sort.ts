/**
 * Repository の一覧の並べ替えの補助。memory 実装と Firestore 実装が同じ並び順（repositories.contract.test.ts が固定）
 * を返すよう、比較の規則を 1 か所に持つ。
 */

/** createdAt（数値でなければ 0）。 */
export function createdAtOf(value: { createdAt?: unknown }): number {
  return typeof value.createdAt === 'number' ? value.createdAt : 0;
}

/** id の昇順（文字列の辞書順）。 */
export function compareIds(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** createdAt 昇順、同値なら id 昇順。 */
export function byCreatedAtAsc<T extends { id: string; createdAt?: unknown }>(a: T, b: T): number {
  return createdAtOf(a) - createdAtOf(b) || compareIds(a, b);
}

/** createdAt 降順、同値なら id 昇順。 */
export function byCreatedAtDesc<T extends { id: string; createdAt?: unknown }>(a: T, b: T): number {
  return createdAtOf(b) - createdAtOf(a) || compareIds(a, b);
}
