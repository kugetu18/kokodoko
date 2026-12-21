import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CurrentLocationPin from './CurrentLocationPin';
import { VISITOR_TEXT } from './i18n/visitorText';
import { VisitorTextProvider } from './i18n/visitorTextContext';

// 外枠（最初の div）の開始タグだけを取り出す
function outerTag(html: string): string {
  const match = html.match(/^<div[^>]*>/);
  if (!match) throw new Error(`外枠が見つからない: ${html}`);
  return match[0];
}

describe('CurrentLocationPin（現在地のピン）の読み上げ', () => {
  const html = renderToStaticMarkup(
    createElement(CurrentLocationPin, { x: 0.25, y: 0.75, label: '1Fインフォメーション' }),
  );

  // aria-label は画面の言語で読まれ、英語の画面で日本語の名前が英語の発音になるので、外枠には何も付けない
  it('外枠に role も aria-label も付けない', () => {
    expect(outerTag(html)).not.toContain('role=');
    expect(outerTag(html)).not.toContain('aria-label=');
    expect(html).not.toContain('aria-label=');
  });

  // 読み上げは見える札に任せる。札を読み上げから外さず、名前は lang="ja" のまま読ませる
  it('見える札（前置き + lang="ja" の名前）を読ませる', () => {
    expect(html).not.toContain('aria-hidden');
    expect(html).toContain('いま: <span lang="ja">1Fインフォメーション</span>');
  });

  it('英語の画面では前置きが英語で、名前は日本語のまま', () => {
    const en = renderToStaticMarkup(
      createElement(
        VisitorTextProvider,
        { value: VISITOR_TEXT.en },
        createElement(CurrentLocationPin, { x: 0.25, y: 0.75, label: '1Fインフォメーション' }),
      ),
    );
    expect(outerTag(en)).not.toContain('aria-label=');
    expect(en).not.toContain('aria-hidden');
    expect(en).toContain('Here: <span lang="ja">1Fインフォメーション</span>');
  });

  // 見た目と操作は変えない（位置・クリックを通さない指定・点滅）
  it('位置とクリックを通さない指定は元のまま', () => {
    expect(outerTag(html)).toContain('class="absolute pointer-events-none"');
    expect(outerTag(html)).toContain('left:25%;top:75%;transform:translate(-50%, -50%)');
    expect(html).toContain('animate-pin-dot-blink');
  });
});
