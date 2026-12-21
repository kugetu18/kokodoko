import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import tailwindColors from 'tailwindcss/colors';
import { describe, expect, it } from 'vitest';
import tailwindConfig from '../../../tailwind.config';
import AuthDeniedPage from './denied/page';
import AuthSignedOutPage from './signed-out/page';

// WCAG 2 の相対輝度
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG 2 のコントラスト比（明るい方 + 0.05）÷（暗い方 + 0.05）
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// 画面の地の色は globals.css が決める。明るい配色は :root、暗い配色は media query の中の :root
const css = readFileSync(join(__dirname, '..', '..', 'styles', 'globals.css'), 'utf8');
const lightBackground = css.match(/:root\s*\{\s*--background:\s*(#[0-9a-f]{6})/i)?.[1] ?? '';
const darkBackground =
  css.match(/prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{\s*--background:\s*(#[0-9a-f]{6})/i)?.[1] ?? '';

// 描いた HTML から、ログインへのリンク（a 要素）の class を取り出す
function loginLinkClass(html: string): string {
  const match = html.match(/<a href="\/auth\/login" class="([^"]*)"/);
  if (!match) throw new Error(`ログインへのリンクが見つからない: ${html}`);
  return match[1];
}

describe('ログインへのリンクの色（拒否の画面・ログアウト後の画面）', () => {
  it('地の色を css から読み取れている', () => {
    expect(lightBackground).toBe('#ffffff');
    expect(darkBackground).toBe('#0a0a0a');
  });

  // `dark:` の指定が、OS の配色の設定（prefers-color-scheme）に従って効くのは、darkMode が未指定（既定は media）か
  // media のときだけ。class 方式に変えると、html に dark の class が付かない限り dark: は効かず、
  // 暗い配色でもリンクの色が blue-600 に戻る（地の色は globals.css の media query で暗くなったまま）。
  // そうなっても他の項目は通ってしまうので、設定をここで確かめる
  it('Tailwind の darkMode は、OS の配色に従う方式（未指定か media）', () => {
    const darkMode: unknown = tailwindConfig.darkMode;
    const mode = Array.isArray(darkMode) ? darkMode[0] : darkMode;
    expect([undefined, 'media']).toContain(mode);
  });

  // 明るい配色は blue-600（白地で 4.5:1 以上）、暗い配色だけ blue-500 にする
  it('コントラスト比: 明るい配色は blue-600、暗い配色は blue-500 で 4.5:1 以上（直す前の暗い配色は届かなかった）', () => {
    expect(contrast(tailwindColors.blue[600], lightBackground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tailwindColors.blue[500], darkBackground)).toBeGreaterThanOrEqual(4.5);
    // 直す前: 暗い配色で blue-600 のままだと届かない
    expect(contrast(tailwindColors.blue[600], darkBackground)).toBeLessThan(4.5);
    // 値の目安（小数第 2 位まで）
    expect(contrast(tailwindColors.blue[600], lightBackground)).toBeCloseTo(5.17, 2);
    expect(contrast(tailwindColors.blue[600], darkBackground)).toBeCloseTo(3.83, 2);
    expect(contrast(tailwindColors.blue[500], darkBackground)).toBeCloseTo(5.38, 2);
  });

  // 描いた class が、上で確かめた色の指定と同じであること
  describe('描いたリンクの class', () => {
    it('拒否の画面', () => {
      const classes = loginLinkClass(renderToStaticMarkup(createElement(AuthDeniedPage)));
      expect(classes.split(' ')).toEqual(
        expect.arrayContaining(['text-blue-600', 'dark:text-blue-500']),
      );
    });

    it('ログアウト後の画面（ログアウト・ログイン失敗のどちらも）', async () => {
      for (const reason of [undefined, 'failed']) {
        const element = await AuthSignedOutPage({ searchParams: Promise.resolve({ reason }) });
        const classes = loginLinkClass(renderToStaticMarkup(element));
        expect(classes.split(' ')).toEqual(
          expect.arrayContaining(['text-blue-600', 'dark:text-blue-500']),
        );
      }
    });
  });
});
