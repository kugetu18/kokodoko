import { isChatClosedNotice, type ChatFailure } from './chatResponse';
import type { VisitorText } from './i18n/visitorText';

export interface AnswerHeadingState {
  // 応答を待っている最中か
  busy: boolean;
  // これまでに AI の答えが 1 つでもあるか
  hasModelTurn: boolean;
  // 最新の答えで地図に出せるスポットの数
  matchedCount: number;
  // 直近の質問の失敗（無ければ null）
  error: ChatFailure | null;
}

/**
 * 答えのシートの見出し。
 * 質問を誘う見出し（まだ答えが無い状態）のときだけ、「チャットは休止中」のお知らせが出ていれば、
 * 誘っておいて断る形にならないよう、受け付けていないことを伝える見出しに差し替える。
 * 応答待ちの見出しと、答えがあるときの見出しは、失敗の有無によらず変えない。
 */
export function answerHeading({ busy, hasModelTurn, matchedCount, error }: AnswerHeadingState, text: VisitorText): string {
  if (busy) return text.generatingHeading;
  if (hasModelTurn) return matchedCount > 0 ? text.foundSpotsHeading(matchedCount) : text.noSpotsHeading;
  return error !== null && isChatClosedNotice(error) ? text.chatClosedHeading : text.askPromptHeading;
}
