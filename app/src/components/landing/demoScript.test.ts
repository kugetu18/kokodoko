import { describe, expect, it } from 'vitest';
import {
  DEMO_ANSWER_LINES,
  DEMO_CURRENT,
  DEMO_QUESTION,
  DEMO_SCREEN_READER_TEXT,
  DEMO_SPOTS,
} from './demoScript';

// 丸数字（①②…）。答えの行の先頭とピンの番号を照らし合わせるため
const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];

describe('見本の中身', () => {
  // 1 文字ずつ出す幅は「文字数 × 1em」で決めるので、半角が混じると最後の字が切れたり余白が出たりする
  it('質問は全角の文字だけ', () => {
    expect(DEMO_QUESTION.length).toBeGreaterThan(0);
    expect(DEMO_QUESTION).toMatch(/^[^\x20-\x7e]+$/);
  });

  // ピンは地図の画像に対する割合で置く。回答のカードが下側を覆うので、上側に置く
  it('ピンの位置は 0〜1 の割合で、回答のカードに隠れない上側にある', () => {
    for (const p of [DEMO_CURRENT, ...DEMO_SPOTS]) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(0.55);
    }
  });

  // ピンの番号は 1 から順に並び、答えの行の丸数字と 1 対 1 で合う
  it('ピンの番号と答えの行の丸数字が合う', () => {
    expect(DEMO_SPOTS.map((s) => s.number)).toEqual(DEMO_SPOTS.map((_, i) => i + 1));
    expect(DEMO_ANSWER_LINES.length).toBe(DEMO_SPOTS.length);
    DEMO_ANSWER_LINES.forEach((line, i) => {
      expect(line.startsWith(CIRCLED[i])).toBe(true);
    });
  });

  // 読み上げの説明は、質問とピンの数を含む
  it('読み上げの説明に質問とピンの数が入っている', () => {
    expect(DEMO_SCREEN_READER_TEXT).toContain(DEMO_QUESTION);
    expect(DEMO_SCREEN_READER_TEXT).toContain(`${DEMO_SPOTS.length} つ`);
  });
});
