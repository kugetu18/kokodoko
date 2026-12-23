// Stage2 が返したスポット ID の検証と、fallbackSpotId の分離、答えを差し替えたときの案内窓口のピン。
import { DEFAULT_FALLBACK_MESSAGE } from './prompts';
import type { AiSpotMention } from './types';

/**
 * Stage2 が言及した spotIds を「エリア内実在 ID 集合 + fallbackSpotId」で検証する。
 * ハルシネーション ID と無関係 ID を排除し、順序は Stage2 の出力順を保持。
 */
export function filterValidSpotIds(
  candidates: AiSpotMention[],
  validSpotIds: Set<string>,
  fallbackSpotId: string | undefined
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { id } of candidates) {
    if (seen.has(id)) continue;
    if (id === fallbackSpotId || validSpotIds.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

// 比べるときに落とす文字。空白（全角・改行を含む）は AI の書き方で揺れるので、すべて除く。
const WHITESPACE = /\s+/g;
// 設定文言の末尾の句読点。AI が句点を付け替えても一致とみなすため、設定文言の側だけ末尾から除く。
const TRAILING_PUNCTUATION = /[。．.！!？?、，,]+$/;

/**
 * 回答の文が「該当なし時の応答」かを判定する。
 * 比べる文言は、エリアの設定文言（無ければ AI に指示するのと同じ既定の文言）。
 * 空白を除いたうえで、末尾の句読点を除いた設定文言が回答の中に含まれていれば該当なしとみなす
 * （AI が前後に文を付け足しても該当なしと判定できるよう、完全一致ではなく包含で比べる）。
 * AI は設定文言を入力の言語に訳すため、日本語以外の回答では一致しない。
 */
export function isFallbackAnswer(answerText: string, fallbackMessage: string | undefined): boolean {
  const needle = (fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE)
    .replace(WHITESPACE, '')
    .replace(TRAILING_PUNCTUATION, '');
  return answerText.replace(WHITESPACE, '').includes(needle);
}

/** fallbackSpotId を該当なしのピンとして分けるかの判定に使う、その回の材料。 */
export interface FallbackSplitContext {
  /** Stage1 が質問に合う場所として選び、実在の確認を通った spotIds。 */
  stage1SpotIds: readonly string[];
  /** Stage2 の回答の文。 */
  answerText: string;
  /** エリアの「答えられないときの文」（未設定なら undefined）。 */
  fallbackMessage: string | undefined;
}

/**
 * AI 出力の spotIds から fallbackSpotId を分離してレスポンス形に整形。
 * 来館者 UI 側で「通常ピン」と「案内窓口ピン」を別扱いできるようにする。
 *
 * fallbackSpotId のスポットは、コインロッカーなど別の機能も持つことがあるため、ID だけでは分けない。
 * Stage1 がそのスポットを質問に合う場所として選んでいて、かつ回答が該当なしの文でないときは、
 * 答えの場所として案内したとみなし、通常ピンとして Stage2 の出力順のまま残す（回答の①②の番号と揃う）。
 * Stage1 が選んでいなければ、Stage2 はそのスポットの説明を見ておらず、該当なしの指示でしか
 * spots に入れられないので、該当なしのピンとして分ける。
 */
export function splitFallbackFromSpotIds(
  aiSpotIds: string[],
  fallbackSpotId: string | undefined,
  context: FallbackSplitContext
): { spotIds: string[]; fallbackSpotId?: string } {
  if (!fallbackSpotId || !aiSpotIds.includes(fallbackSpotId)) {
    return { spotIds: aiSpotIds };
  }
  const answeredAsPlace =
    context.stage1SpotIds.includes(fallbackSpotId) &&
    !isFallbackAnswer(context.answerText, context.fallbackMessage);
  if (answeredAsPlace) {
    return { spotIds: aiSpotIds };
  }
  return {
    spotIds: aiSpotIds.filter((id) => id !== fallbackSpotId),
    fallbackSpotId,
  };
}

/**
 * データに無い時間・料金の文を外して差し替えた答えのピンを決める。
 * 差し替えた文は係員や案内窓口への問い合わせを勧めるので、ほかのピンが無ければ案内窓口のピンを出す。
 * 場所のピンがあるときは、答えた場所が見分けにくくならないよう、案内窓口のピンは出さない。
 */
export function pinsAfterReplacement(
  spotIds: string[],
  fallbackSpotId: string | undefined
): { spotIds: string[]; fallbackSpotId?: string } {
  return spotIds.length === 0 && fallbackSpotId ? { spotIds, fallbackSpotId } : { spotIds };
}
