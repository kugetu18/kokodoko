import { describe, expect, it } from 'vitest';
import { answerHeading, type AnswerHeadingState } from './answerHeading';
import type { ChatFailure } from './chatResponse';
import { VISITOR_TEXT } from './i18n/visitorText';

const ja = VISITOR_TEXT.ja;
const en = VISITOR_TEXT.en;

const CLOSED: ChatFailure = { kind: 'http', status: 503, serverMessage: 'ただいまチャットは休止中です。' };

// 質問の前の状態を土台に、必要な項目だけ上書きする
function state(overrides: Partial<AnswerHeadingState> = {}): AnswerHeadingState {
  return { busy: false, hasModelTurn: false, matchedCount: 0, error: null, ...overrides };
}

describe('answerHeading（答えのシートの見出し）', () => {
  it('質問の前は、質問を誘う見出し', () => {
    expect(answerHeading(state(), ja)).toBe(ja.askPromptHeading);
  });

  it('答えがまだ無く、休止中（503）の失敗なら、受け付けていない見出しに差し替える', () => {
    expect(answerHeading(state({ error: CLOSED }), ja)).toBe('いまは質問を受け付けていません');
    expect(answerHeading(state({ error: CLOSED }), en)).toBe("We're not taking questions right now");
  });

  // 休止中を示すのは、本文が読める 503 だけ。ほかの失敗では、見出しは今のまま
  it.each<[string, ChatFailure]>([
    ['429', { kind: 'http', status: 429, serverMessage: null }],
    ['500', { kind: 'http', status: 500, serverMessage: null }],
    ['本文が読めない応答', { kind: 'invalidResponse' }],
    ['通信の失敗', { kind: 'network' }],
  ])('答えがまだ無く、休止中以外の失敗（%s）なら、見出しは変えない', (_label, error) => {
    expect(answerHeading(state({ error }), ja)).toBe(ja.askPromptHeading);
  });

  it('応答待ちの見出しは、失敗が残っていても変えない', () => {
    expect(answerHeading(state({ busy: true }), ja)).toBe(ja.generatingHeading);
    expect(answerHeading(state({ busy: true, error: CLOSED }), ja)).toBe(ja.generatingHeading);
  });

  it('答えがあるときの見出しは、休止中の失敗が出ていても変えない', () => {
    expect(answerHeading(state({ hasModelTurn: true, matchedCount: 2, error: CLOSED }), ja)).toBe(ja.foundSpotsHeading(2));
    expect(answerHeading(state({ hasModelTurn: true, matchedCount: 0, error: CLOSED }), ja)).toBe(ja.noSpotsHeading);
    expect(answerHeading(state({ hasModelTurn: true, matchedCount: 3 }), en)).toBe(en.foundSpotsHeading(3));
  });
});
