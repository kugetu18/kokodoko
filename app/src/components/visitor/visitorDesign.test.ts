import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 来館者画面の部品（最初の描画には出ない状態の class や、使わない色が残っていないかも見るので、ソースの文字列で確かめる）
const VISITOR_DIR = __dirname;
const COMPONENTS_DIR = join(VISITOR_DIR, '..');
const SRC_DIR = join(COMPONENTS_DIR, '..');
const VISITOR_PAGE_DIR = join(SRC_DIR, 'app', 'g', '[anchorId]');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

// 確定したロゴのデザイン（SVG）の path の d を出てくる順に改行でつないだ文字列の sha256。
// 写すときに 1 文字でも変わると、文字ごとの支点（logo-motion.css）とずれて動きが崩れる
const LOGO_D_SHA256 = '2d2e8c22be3833dc902bfdfa5217067d966a79c5af5552d16b8d2710dec0b9ee';
// 確定したロゴの fill の並び（KoKo: 影 4・縁 4・塗り 4、どこ？: 影 3・縁 3・塗り 3）
const LOGO_FILLS = [
  ...Array(4).fill('#ff486f'),
  ...Array(4).fill('#083c24'),
  '#ff7e00', '#36bfbe', '#ff7e00', '#36bfbe',
  ...Array(3).fill('#ff486f'),
  ...Array(3).fill('#083c24'),
  '#ff7e00', '#36bfbe', '#ff7e00',
];

// Tailwind の灰色（試験の中に値で持つ。Tailwind の既定の色で、この製品では変えていない）
const TAILWIND = {
  white: '#ffffff',
  'gray-500': '#6b7280',
  'gray-600': '#4b5563',
};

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

describe('コントラスト比の計算の形', () => {
  // 白と黒は 21:1、同じ色どうしは 1:1（式の取り違えを防ぐ）
  it('白と黒は 21、同じ色は 1', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrast('#6b7280', '#6b7280')).toBeCloseTo(1, 5);
  });
});

describe('ロゴの写しが確定したロゴと同じ', () => {
  const logo = read(join(COMPONENTS_DIR, 'brand', 'Logo.tsx'));
  const ds = [...logo.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
  const fills = [...logo.matchAll(/<path [^>]*fill="([^"]+)"/g)].map((m) => m[1]);

  // 7 文字 × 影・縁取り・塗りの 3 層
  it('path が 21 個ある', () => {
    expect((logo.match(/<path /g) ?? []).length).toBe(21);
    expect(ds.length).toBe(21);
  });

  // viewBox は文字ごとの支点の単位なので変えない
  it('viewBox が 0 0 2697 1164', () => {
    expect(logo).toContain('viewBox="0 0 2697 1164"');
  });

  // path の形が確定したロゴから 1 文字も変わっていない
  it('path の d が確定したロゴと同じ', () => {
    expect(createHash('sha256').update(ds.join('\n')).digest('hex')).toBe(LOGO_D_SHA256);
  });

  // 重なりの順（影 → 縁 → 塗り）と色が確定したロゴと同じ
  it('fill の並びが確定したロゴと同じ', () => {
    expect(fills).toEqual(LOGO_FILLS);
  });

  // 動きは CSS だけで付ける（JS の「動きを減らす」判定は使わない）
  it('Logo と LogoIntro は useReducedMotion を使わない', () => {
    expect(logo).not.toContain('useReducedMotion');
    expect(read(join(VISITOR_DIR, 'LogoIntro.tsx'))).not.toContain('useReducedMotion');
  });

  // 数秒で消える飾りなので、外側の要素で読み上げから外す
  it('LogoIntro の外側の要素に aria-hidden="true" がある', () => {
    expect(read(join(VISITOR_DIR, 'LogoIntro.tsx'))).toContain('<div className="logo-intro" aria-hidden="true">');
  });
});

describe('ロゴの置き場所', () => {
  // 地図の領域にちょうど 1 つ。key を付けると描き直しで動きがやり直しになる
  it('VisitorView に <LogoIntro /> がちょうど 1 回あり、key が付いていない', () => {
    const view = read(join(COMPONENTS_DIR, 'VisitorView.tsx'));
    expect((view.match(/<LogoIntro\b/g) ?? []).length).toBe(1);
    expect((view.match(/<LogoIntro \/>/g) ?? []).length).toBe(1);
  });

  // layout や page に置くと、QR が見つからないときの画面にも出てしまう
  it('来館者画面の page と layout にはロゴが無い', () => {
    for (const name of ['page.tsx', 'layout.tsx']) {
      expect(read(join(VISITOR_PAGE_DIR, name))).not.toMatch(/\bLogo(Intro)?\b/);
    }
  });
});

describe('文字と地のコントラスト比が 4.5:1 以上', () => {
  const globals = read(join(SRC_DIR, 'styles', 'globals.css'));
  // globals.css の --brand-* の値を読む（色の値はそこにだけ書く決まり）
  const brand = (name: string): string => {
    const m = globals.match(new RegExp(`--brand-${name}:\\s*(#[0-9a-fA-F]{6});`));
    if (!m) throw new Error(`--brand-${name} が globals.css に無い`);
    return m[1].toLowerCase();
  };
  // 来館者画面の地の色（visitor-shell の background-color）
  const shellBg = globals.match(/\.visitor-shell\s*\{[^}]*background-color:\s*(#[0-9a-fA-F]{6});/)?.[1] ?? '';

  // 各行: 確かめる場所、部品のファイル、そのファイルに含まれるはずの class（色の当て方が変わったら気づくため）、文字の色、地の色
  const cases: [string, string, string, string, string][] = [
    ['検索欄の薄字', 'visitor/SearchBar.tsx', 'placeholder-gray-500', TAILWIND['gray-500'], TAILWIND.white],
    ['現在地の札', 'visitor/CurrentLocationPin.tsx', 'bg-brand-aqua text-brand-green', brand('green'), brand('aqua')],
    ['ピンの番号（白い丸の上）', 'visitor/NumberedPin.tsx', 'className="fill-brand-green"', brand('green'), TAILWIND.white],
    ['チップの番号の丸', 'visitor/SpotChip.tsx', 'bg-brand-orange text-brand-green', brand('green'), brand('orange')],
    ['チップの詳細ありの印', 'visitor/SpotChip.tsx', 'bg-brand-green text-white', TAILWIND.white, brand('green')],
    ['ピンの ⓘ', 'visitor/NumberedPin.tsx', 'fill="white"', TAILWIND.white, brand('green')],
    ['ヘッダーのアイコン（白いピルの上）', 'visitor/SearchBar.tsx', 'text-brand-green', brand('green'), TAILWIND.white],
    ['言語の切り替えボタン（白い地）', 'visitor/LanguageSwitch.tsx', 'bg-white border-[1.5px] border-brand-green text-brand-green', brand('green'), TAILWIND.white],
    ['回答欄の見出し', 'VisitorView.tsx', 'font-semibold pt-1 text-brand-green', brand('green'), TAILWIND.white],
    ['詳細カードの閉じる「×」', 'VisitorView.tsx', 'text-gray-500 hover:text-gray-700', TAILWIND['gray-500'], TAILWIND.white],
  ];

  it.each(cases)('%s', (_label, file, cls, fg, bg) => {
    expect(read(join(COMPONENTS_DIR, file))).toContain(cls);
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  // 見つからないときの画面の ID の行は、visitor-shell の地の上に出る
  it('見つからない画面の ID の行', () => {
    expect(shellBg).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(read(join(VISITOR_PAGE_DIR, 'page.tsx'))).toContain('<p className="text-xs text-gray-600 mt-4">');
    expect(contrast(TAILWIND['gray-600'], shellBg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('古い色が残っていない', () => {
  // 来館者画面の部品（VisitorView と visitor/ の下の .tsx）
  const files = [
    join(COMPONENTS_DIR, 'VisitorView.tsx'),
    ...readdirSync(VISITOR_DIR)
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => join(VISITOR_DIR, f)),
  ];

  // 比が足りなかった色と、製品の色に置き換えた前の色・書体の指定
  it.each(['#ea580c', 'bg-orange-600', 'sky-600', 'placeholder-gray-400', 'bg-gray-800', 'system-ui, -apple-system'])(
    '%s が無い',
    (old) => {
      expect(files.length).toBeGreaterThan(5);
      expect(files.filter((f) => read(f).includes(old))).toEqual([]);
    },
  );
});
