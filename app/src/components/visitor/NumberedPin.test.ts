import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import NumberedPin from './NumberedPin';
import { VISITOR_TEXT } from './i18n/visitorText';
import { VisitorTextProvider } from './i18n/visitorTextContext';

// 外枠（最初の div）の開始タグだけを取り出す（中のボタンや SVG の属性と混ざらないようにするため）
function outerTag(html: string): string {
  const match = html.match(/^<div[^>]*>/);
  if (!match) throw new Error(`外枠が見つからない: ${html}`);
  return match[0];
}

// 試験で使うピン。interactive と hasDetail 以外は固定
function renderPin(props: { interactive: boolean; hasDetail?: boolean; showLabel?: boolean }): string {
  return renderToStaticMarkup(
    createElement(NumberedPin, {
      x: 0.5,
      y: 0.5,
      number: 2,
      label: 'カフェ',
      showLabel: false,
      ...props,
    }),
  );
}

describe('NumberedPin（番号つきのピン）の読み上げ', () => {
  // 押せないピン（紹介ページの見本）は、外枠に img の役割を付けて名前を確実に読ませる
  describe('詳細を開けないピン（ボタンが無い）', () => {
    const html = renderPin({ interactive: false });

    it('外枠に role="img" と名前がある', () => {
      const tag = outerTag(html);
      expect(tag).toContain('role="img"');
      expect(tag).toContain('aria-label="2. カフェ"');
    });

    it('ボタンは無い', () => {
      expect(html).not.toContain('<button');
    });

    // img の中身は読み上げの対象外なので、図や札に aria-hidden は足さない
    it('中の図と札には aria-hidden を足さない', () => {
      const labeled = renderPin({ interactive: false, showLabel: true });
      expect(labeled).not.toMatch(/<svg[^>]*aria-hidden/);
      expect(labeled).not.toMatch(/<span lang="ja"[^>]*aria-hidden/);
      expect(labeled).toContain('>カフェ</span>');
    });
  });

  // 押せるピンは、img にすると中のボタンが読み上げから隠れるので、外枠には何も付けない
  describe('詳細を開けるピン（aria-label つきのボタンがある）', () => {
    const html = renderPin({ interactive: true, hasDetail: true, showLabel: true });

    it('外枠に role も aria-label も付けない', () => {
      const tag = outerTag(html);
      expect(tag).not.toContain('role=');
      expect(tag).not.toContain('aria-label=');
    });

    it('ボタンの名前だけが読まれる（画面の言語の名前）', () => {
      expect(html).toContain('aria-label="2. カフェ（タップで詳細）"');
      // 名前を持つ要素は、ボタンの 1 つだけ
      expect(html.match(/aria-label=/g)).toHaveLength(1);
      expect(html).not.toContain('role="img"');
    });

    it('英語の画面では英語のボタンの名前になる', () => {
      const en = renderToStaticMarkup(
        createElement(
          VisitorTextProvider,
          { value: VISITOR_TEXT.en },
          createElement(NumberedPin, {
            x: 0.5,
            y: 0.5,
            number: 2,
            label: 'カフェ',
            showLabel: false,
            interactive: true,
          }),
        ),
      );
      expect(en).toContain('aria-label="2. カフェ (tap for details)"');
      expect(outerTag(en)).not.toContain('aria-label=');
    });

    // ボタンの名前に数字が入っているので、図の中の数字は読み上げから外す。
    // 名前の札は外さず、lang="ja" のまま読ませる（英語の画面でも日本語の名前を日本語の発音で読むため）
    it('図は読み上げから外し、名前の札は日本語のまま読ませる', () => {
      expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
      expect(html).toMatch(/<span lang="ja" class="[^"]*">カフェ<\/span>/);
      expect(html).not.toMatch(/<span lang="ja"[^>]*aria-hidden/);
    });

    // 詳細の有無に関係なく、ボタンがあれば外枠は同じ
    it('詳細が無いスポットでも、ボタンがあれば外枠に名前を付けない', () => {
      const noDetail = renderPin({ interactive: true, hasDetail: false });
      expect(outerTag(noDetail)).not.toContain('role=');
      expect(outerTag(noDetail)).not.toContain('aria-label=');
    });
  });

  // 見た目と操作は変えない
  describe('見た目と操作', () => {
    it('位置・ボタンの大きさ・ⓘ の印は、押せるかどうかに関わらず同じ', () => {
      const html = renderPin({ interactive: true, hasDetail: true });
      expect(outerTag(html)).toContain('left:50%;top:50%;transform:translate(-50%, -100%)');
      expect(html).toContain('width:48px;height:48px');
      expect(html).toContain('type="button"');
      // ⓘ の印は元から読み上げ対象外
      expect(html).toContain('<g aria-hidden="true">');
    });
  });
});
