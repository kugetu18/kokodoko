/**
 * SDK の例外の HTTP ステータス（ApiError の status）。数値でない・取れなければ undefined。
 * Gemini の LLM・埋め込みの 2 つのクライアントが、失敗の分類と再試行の判定に使う。
 */
export function statusOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}
