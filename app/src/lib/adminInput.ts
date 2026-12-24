/**
 * 管理用の API の入力の検査（本文の読み取り・型・長さ・ID の形）。
 *
 * 管理用の API はログインした管理者だけが呼べるが、壊れた本文や想定外の型で 500 にならないよう、
 * また長すぎる値が AI への指示文や一覧に入って費用を押し上げないよう、各 route の最初でこの関数を使って確かめる。
 * どの関数も例外を投げず、結果（ok / error）を返す。error は利用者（管理者）に返してよい文言。
 */
import { NextResponse } from 'next/server';
import { MAX_LABEL_CHARS, MAX_URL_CHARS } from '@/lib/adminLimits';
import { isValidAreaId, readChatBody } from '@/lib/chat/request';
import { normalizeLabelInputs, type Position } from '@/lib/types';

/** 名前（スポット・エリア・アンカー）の最大文字数。 */
export const MAX_NAME_CHARS = 100;
/** スポットの説明の最大文字数。 */
export const MAX_DESCRIPTION_CHARS = 2_000;
/** ラベル 1 個の最大文字数（trim の後）。管理画面の入力欄の上限と同じ値を使うため、定義は adminLimits.ts にある。 */
export { MAX_LABEL_CHARS };
/** 1 つのスポットに付けられるラベルの最大個数（重複を除いた後）。 */
export const MAX_LABELS = 20;
/** エリアの「該当なしのときの案内文」の最大文字数。管理画面の入力欄の上限（200 文字）と同じにする。 */
export const MAX_FALLBACK_MESSAGE_CHARS = 200;
/** スポットの外部リンク（url）の最大文字数。管理画面の入力欄の上限と同じ値を使うため、定義は adminLimits.ts にある。 */
export { MAX_URL_CHARS };

/** 本文が JSON のオブジェクトとして読めないときの文言。 */
export const INVALID_JSON_MESSAGE = '本文は JSON のオブジェクトで送ってください';
/** 画像の登録で、本文を multipart/form-data として読めないときの文言。 */
export const INVALID_MULTIPART_MESSAGE = '本文は multipart/form-data で送ってください';
/** 位置が 0〜1 の数値の組でないときの文言。 */
export const INVALID_POSITION_MESSAGE = 'position は 0.0〜1.0 の正規化座標です';

/** 本文で指定された親のエリアが無い（または ID の形でない）ときの文言。 */
export const AREA_NOT_FOUND_MESSAGE = '指定されたエリアが存在しません';

/** 入力の誤りの応答（400）。形は管理用の API の他の誤りと同じ { success: false, error }。 */
export function badRequest(error: string): NextResponse {
  return NextResponse.json({ success: false, error }, { status: 400 });
}

/** 検査の結果。ok でなければ error は利用者に返してよい文言。 */
export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const fail = <T>(error: string): Checked<T> => ({ ok: false, error });

/**
 * 保存先の ID（エリア・スポット・アンカー・ナレッジ）の形か。英数字・`_`・`-` だけ、先頭は英数字、1〜64 文字。
 * チャットの API が areaId に使う検査と同じ規則で、採番（`<種類>_<英数字>`）はこの形に収まる。
 * `/` や `..` を含む値を、Firestore の doc() や保存先のキーに渡す前に弾く。
 */
export function isValidEntityId(value: unknown): value is string {
  return isValidAreaId(value);
}

/** 本文を JSON として読み、オブジェクト（配列・null を除く）のときだけ返す。読めなければ null。 */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const read = await readChatBody(request);
  return read.ok ? read.body : null;
}

/** 文字数の上限の文言（例: 「name は 100 文字以内にしてください」）。 */
function tooLongMessage(field: string, maxChars: number): string {
  return `${field} は ${maxChars.toLocaleString('en-US')} 文字以内にしてください`;
}

/** 文字列でないときの文言。 */
export function notStringMessage(field: string): string {
  return `${field} は文字列で指定してください`;
}

/**
 * 任意の文字列の項目。キーが無ければ undefined、文字列なら trim した値を返す。
 * 文字列以外（数値・配列・null など）と、trim の後に上限を超える値は誤り。
 */
export function checkOptionalString(value: unknown, field: string, maxChars?: number): Checked<string | undefined> {
  if (value === undefined) return ok(undefined);
  if (typeof value !== 'string') return fail(notStringMessage(field));
  const trimmed = value.trim();
  if (maxChars !== undefined && trimmed.length > maxChars) return fail(tooLongMessage(field, maxChars));
  return ok(trimmed);
}

/** checkOptionalString と同じだが、null（明示のクリア）も受け付けてそのまま返す。 */
export function checkNullableString(
  value: unknown,
  field: string,
  maxChars?: number,
): Checked<string | null | undefined> {
  return value === null ? ok(null) : checkOptionalString(value, field, maxChars);
}

/**
 * ラベルの配列。キーが無ければ undefined。文字列の配列なら、trim → 空除外 → 重複除去した値を返す。
 * 配列でない値・文字列でない要素・1 個の長さや個数の上限を超えるものは誤り。
 */
export function checkLabels(value: unknown): Checked<string[] | undefined> {
  if (value === undefined) return ok(undefined);
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return fail('labels は文字列の配列で指定してください');
  }
  const labels = normalizeLabelInputs(value);
  if (labels.some((label) => label.length > MAX_LABEL_CHARS)) {
    return fail(`ラベルは 1 個 ${MAX_LABEL_CHARS} 文字以内にしてください`);
  }
  if (labels.length > MAX_LABELS) return fail(`ラベルは ${MAX_LABELS} 個までにしてください`);
  return ok(labels);
}

/** 0〜1（両端を含む）の有限の数値か。数字の文字列は受け付けない。 */
const isUnitNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** マップ上の位置（x・y とも 0〜1 の数値）。 */
export function checkPosition(value: unknown): Checked<Position> {
  if (typeof value === 'object' && value !== null) {
    const { x, y } = value as { x?: unknown; y?: unknown };
    if (isUnitNumber(x) && isUnitNumber(y)) return ok({ x, y });
  }
  return fail(INVALID_POSITION_MESSAGE);
}

/**
 * 申告の Content-Length が上限を超えているか。本文を読み込む前に、明らかに大きすぎる要求を断るために使う。
 * ヘッダーが無い・数字でないときは false（読み込んだ後の大きさの検査に任せる）。
 */
export function declaredBodyExceeds(request: Request, maxBytes: number): boolean {
  const raw = request.headers.get('content-length')?.trim();
  if (!raw || !/^\d+$/.test(raw)) return false;
  return Number(raw) > maxBytes;
}
