// 「質問の種類」の値と型、および外から受け取った値をその値にそろえる関数。
// AI の出力や保存済みの記録は中身が保証されないため、読み取る側はここを通して扱う。

/**
 * 質問の種類。
 * - place: 場所を探す質問と、個々の施設・設備の名前や種類が出る質問（有無・時間・料金などだけを聞くものも、複合も含む）。
 *   行き先の案内が答えになる遠回しの質問も含む
 * - info: 場所を探さず、個々の施設・設備も挙げない、施設全体についての質問（時間・料金・ルール・イベント・歴史・サービスなど）
 * - other: 上の 2 つ以外（施設の案内と関係ない依頼など）。指示の書き換えを求める依頼は、場所の語があっても other
 * - unknown: 判定が読めなかった、または項目が無い古い記録
 */
export const QUESTION_KINDS = ['place', 'info', 'other', 'unknown'] as const;

export type QuestionKind = (typeof QUESTION_KINDS)[number];

/**
 * 'place' / 'info' / 'other' と完全に一致する文字列はそのまま返し、それ以外はすべて 'unknown' にする。
 * 表記の揺れ（大文字・前後の空白）は直さない。
 */
export function normalizeQuestionKind(value: unknown): QuestionKind {
  if (value === 'place' || value === 'info' || value === 'other') return value;
  return 'unknown';
}
