// チャット API のリクエスト本文の読み取りと areaId の形式の検査。
// Firestore・検索・LLM を呼ぶ前に、形の崩れた要求を安く弾くために使う。

/** areaId の最大文字数。 */
export const MAX_AREA_ID_LENGTH = 64;

/**
 * areaId の形式: 英数字・`_`・`-` のみ、先頭は英数字、1〜64 文字。
 * 先頭を英数字に限ることで、予約されたスコープ名（`_global`・`_all`）や `.`・`..`、
 * パスの区切り（`/`）を含む値を、Firestore のドキュメント ID やキャッシュの鍵に使う前に弾く。
 */
const AREA_ID_PATTERN = new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]{0,${MAX_AREA_ID_LENGTH - 1}}$`);

/** areaId が文字列で、決めた形式に合うときだけ true。 */
export function isValidAreaId(value: unknown): value is string {
  return typeof value === 'string' && AREA_ID_PATTERN.test(value);
}

export type ChatBodyReadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; reason: 'invalid_json' | 'not_object' };

/**
 * 本文を JSON として読み、オブジェクト（配列・null を除く）であることを確かめる。
 * 読めない本文は invalid_json、オブジェクトでない本文は not_object として返す（例外にしない）。
 */
export async function readChatBody(request: Request): Promise<ChatBodyReadResult> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_object' };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}
