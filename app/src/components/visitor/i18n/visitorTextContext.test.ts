import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CurrentLocationPin from '../CurrentLocationPin';
import { VISITOR_TEXT } from './visitorText';
import { VisitorTextProvider, useVisitorText } from './visitorTextContext';

// HTML からタグを除いた、画面に出る文字
function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

describe('useVisitorText', () => {
  // 提供する側が無いと、既定の言語の辞書が返る
  it('提供する側が無い場所では、日本語の辞書を返す', () => {
    let received: unknown;
    function Probe() {
      received = useVisitorText();
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    expect(received).toBe(VISITOR_TEXT.ja);
  });

  // 来館者画面は、選んでいる言語の辞書を配る
  it('提供する側があれば、その辞書を返す（英語の現在地のピン）', () => {
    const html = renderToStaticMarkup(
      createElement(
        VisitorTextProvider,
        { value: VISITOR_TEXT.en },
        createElement(CurrentLocationPin, { x: 0.5, y: 0.5, label: '1Fインフォメーション' }),
      ),
    );
    expect(html).toContain('aria-label="You are here: 1Fインフォメーション"');
    // 前置きは英語、名前は日本語の lang のまま。見える文字は以前と同じ「Here: 〜」
    expect(html).toContain('Here: <span lang="ja">1Fインフォメーション</span>');
    expect(visibleText(html)).toBe('Here: 1Fインフォメーション');
  });

  // 紹介ページの見本は、提供する側が無いまま現在地のピンを描く。以前と同じ文字が出ること
  it('提供する側が無くても、現在地のピンは「いま: 〜」と読み上げの「現在地: 〜」を出す', () => {
    const html = renderToStaticMarkup(
      createElement(CurrentLocationPin, { x: 0.5, y: 0.5, label: '1Fインフォメーション' }),
    );
    expect(html).toContain('aria-label="現在地: 1Fインフォメーション"');
    // 見える文字は、名前を分ける前と 1 文字も変わらない（間の空白も）
    expect(html).toContain('いま: <span lang="ja">1Fインフォメーション</span>');
    expect(visibleText(html)).toBe('いま: 1Fインフォメーション');
  });
});
