import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LabelPromotionCandidate } from '@/lib/labelSuggestion';
import LabelSuggestionsWidget from './LabelSuggestionsWidget';

/** 部品を描いて HTML を返す。 */
function render(candidates: LabelPromotionCandidate[], errorMessage: string | null = null) {
  return renderToStaticMarkup(createElement(LabelSuggestionsWidget, { candidates, errorMessage }));
}

const candidates: LabelPromotionCandidate[] = [
  { label: 'A&B', spotCount: 4, areaIds: new Set(['a', 'b']) },
  { label: '夜景', spotCount: 3, areaIds: new Set(['a']) },
];

describe('LabelSuggestionsWidget', () => {
  it('各行に、その名前で足すフォームを開くリンクを付ける', () => {
    const html = render(candidates);
    expect(html.match(/>定番に足す</g)).toHaveLength(2);
    expect(html).toContain('href="/admin/labels?name=A%26B"');
    expect(html).toContain('aria-label="「夜景」を定番に足す"');
    // 複数のエリアで使われている 1 行にだけ印が付く
    expect(html.match(/aria-label="複数エリアで使用"/g)).toHaveLength(1);
  });

  it('画面から足せることを案内する', () => {
    const html = render([]);
    expect(html).toContain('定番のラベルを足す画面が開きます');
    expect(html).not.toContain('システムの変更が必要');
    expect(html).toContain('3 か所以上で使われている自由ラベルはありません。');
  });

  it('失敗したときは、渡された候補も「ありません」も出さず、失敗の文だけを出す', () => {
    const html = render(candidates, '読めませんでした');
    expect(html).toContain('読めませんでした');
    expect(html).not.toContain('夜景');
    expect(html).not.toContain('自由ラベルはありません');
  });
});
