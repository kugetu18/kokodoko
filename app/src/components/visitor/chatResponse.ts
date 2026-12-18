/**
 * 来館者画面が送った質問（/api/chat）の応答を読み、成功か、失敗の種類に分ける。
 *
 * 失敗は文ではなく種類で持つ。表示するときに今の言語の辞書から文を選ぶので、エラーを出している間に
 * 言語を切り替えても、エラーの文が新しい言語になる。
 */
import type { VisitorText } from './i18n/visitorText';

// 成功した応答の本文のうち、画面が使う部分
export interface ChatSuccessBody {
  text: string;
  citations?: { title: string }[];
  spotIds?: string[];
  fallbackSpotId?: unknown;
}

// 失敗の種類
export type ChatFailure =
  // サーバーが失敗を返した（HTTP の状態の番号と、サーバーが返した文。文が無ければ null）
  | { kind: 'http'; status: number; serverMessage: string | null }
  // 応答が JSON として読めなかった
  | { kind: 'invalidResponse' }
  // 通信そのものが失敗した
  | { kind: 'network' };

export type ChatResult = { ok: true; body: ChatSuccessBody } | { ok: false; failure: ChatFailure };

// 値が、文字列だけの配列か
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

// 値が、出典の配列（要素は title が文字列の object）か
function isCitationArray(value: unknown): value is { title: string }[] {
  return (
    Array.isArray(value) &&
    value.every(
      (c) => typeof c === 'object' && c !== null && typeof (c as Record<string, unknown>).title === 'string',
    )
  );
}

// 成功の本文の形を確かめる。text は必須の文字列、spotIds と citations は、無いか期待する形の配列。
// fallbackSpotId は形を問わない（使う側で、空でない文字列のときだけ使う）
function isSuccessBody(record: Record<string, unknown>): boolean {
  return (
    typeof record.text === 'string' &&
    (record.spotIds === undefined || isStringArray(record.spotIds)) &&
    (record.citations === undefined || isCitationArray(record.citations))
  );
}

/**
 * 応答を読む。本文が JSON の object として読めなければ invalidResponse、success が true でなければ http の失敗。
 * success が true でも、画面が使う中身の形が合わなければ invalidResponse（描画の途中で壊れないように）。
 */
export async function readChatResponse(res: Response): Promise<ChatResult> {
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, failure: { kind: 'invalidResponse' } };
  }
  if (typeof data !== 'object' || data === null) {
    return { ok: false, failure: { kind: 'invalidResponse' } };
  }
  const record = data as Record<string, unknown>;
  if (record.success !== true) {
    // サーバーの文は、空でない文字列のときだけ使う
    const serverMessage =
      typeof record.error === 'string' && record.error.trim() !== '' ? record.error : null;
    return { ok: false, failure: { kind: 'http', status: res.status, serverMessage } };
  }
  if (!isSuccessBody(record)) {
    return { ok: false, failure: { kind: 'invalidResponse' } };
  }
  return { ok: true, body: record as unknown as ChatSuccessBody };
}

/** 失敗の種類から、今の言語の辞書で表示する文を選ぶ。 */
export function chatFailureText(failure: ChatFailure, text: VisitorText): string {
  switch (failure.kind) {
    case 'http':
      return text.httpErrorMessage(failure.status, failure.serverMessage);
    case 'invalidResponse':
      return text.invalidResponseError;
    case 'network':
      return text.networkError;
  }
}

/**
 * 失敗が「チャットは休止中」のお知らせか。サーバーの応答には機械で読める理由の項目が無く、
 * 休止中（オフ・期限切れ・設定が無い・受付の読み書きの失敗）は 503 でだけ返るので、状態の番号で見分ける。
 * 本文が JSON として読めない 503 は invalidResponse になり、手前の基盤が返した失敗かもしれないので含めない。
 */
export function isChatClosedNotice(failure: ChatFailure): boolean {
  return failure.kind === 'http' && failure.status === 503;
}
