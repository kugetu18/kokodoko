// 簡素な ID 生成（衝突は実用上ほぼ起きない粒度で十分）。
// ストレージ実装には依存しない純関数。採番はアプリ側で行う。
export function generateId(prefix: string): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}`;
}
