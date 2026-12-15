import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// 書体・ロゴ・来館者画面の CSS が置かれた場所（この試験ファイルと同じ styles/ の下）
const STYLES_DIR = __dirname;
const FONT_DIR = join(STYLES_DIR, 'brand', 'zen-maru-gothic');
const FONT_CSS = join(FONT_DIR, 'zen-maru-gothic.css');
const SRC_DIR = join(STYLES_DIR, '..');
const VISITOR_LAYOUT = join(SRC_DIR, 'app', 'g', '[anchorId]', 'layout.tsx');
const LANDING_PAGE = join(SRC_DIR, 'app', 'page.tsx');
const LANDING_COMPONENTS_DIR = join(SRC_DIR, 'components', 'landing');
const ROOT_LAYOUT = join(SRC_DIR, 'app', 'layout.tsx');
const ADMIN_DIR = join(SRC_DIR, 'app', 'admin');
const PRIVACY_DIR = join(SRC_DIR, 'app', 'privacy');

// 書体とロゴの CSS（styles/brand/ の下）を読み込み、font-brand を付けてよいファイル（src/ からの相対パス）。
// 書体を使う画面は、来館者画面（layout で読み込む）と紹介ページ（/ の page で読み込む）の 2 つだけ。
// 全体の layout に入れると管理画面にも載るので、使う画面の layout か page から読み込む決まり
const BRAND_CSS_IMPORTERS = ['app/g/[anchorId]/layout.tsx', 'app/page.tsx'];

// 同梱する太さ。画面で使うのは 400（本文）・500（font-medium）・700（font-semibold / font-bold）だけ
const BUNDLED_WEIGHTS = ['400', '500', '700'];

// 配布元のライセンス文の先頭行（著作権表示）。ライセンス文は 1 文字も変えずに置くので、中身全体も sha256 で固定する
const OFL_FIRST_LINE =
  'Copyright 2021 The Zen Maru Gothic Project Authors (https://github.com/googlefonts/zen-marugothic)';
const OFL_SHA256 = '2a20cf7ce1909d8ee1e949095d340f7d7656705f7c810a2d6faf56800ad0cb3d';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

// CSS のコメントを消す（入手元の URL などをコメントに書いているので、規則の検査からは外す）
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

// @font-face の中身を 1 つずつ取り出す
function fontFaces(css: string): string[] {
  return [...stripCssComments(css).matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
}

// 「@media (prefers-reduced-motion: reduce) { … }」の塊の中身を、入れ子の括弧を数えて取り出す
function reducedMotionBlocks(css: string): string[] {
  const src = stripCssComments(css);
  const blocks: string[] = [];
  const re = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;
  while (re.exec(src)) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < src.length) {
      if (src[i] === '{') depth += 1;
      if (src[i] === '}') depth -= 1;
      i += 1;
    }
    blocks.push(src.slice(re.lastIndex, i - 1));
  }
  return blocks;
}

// フォルダの下のすべての .ts / .tsx を返す（管理画面に書体が入っていないかを確かめるため）
function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return listSources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

// TS / TSX のコメントを消す（部品の説明のコメントに「font-brand」と書いてあるものを、使っている所と数えないため）
function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

// src/ の下の試験以外のソースのうち、条件に合うファイルを src/ からの相対パスで返す
function sourcesWhere(match: (code: string) => boolean): string[] {
  return listSources(SRC_DIR)
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .filter((file) => match(stripTsComments(read(file))))
    .map((file) => relative(SRC_DIR, file))
    .sort();
}

describe('補助関数の形', () => {
  // 入れ子の括弧を持つ塊でも、閉じ括弧まで正しく切り出せること
  it('prefers-reduced-motion の塊を入れ子ごと取り出す', () => {
    const css = '.a{x:1}@media (prefers-reduced-motion: reduce) { .b { y: 2 } .c { z: 3 } } .d{w:4}';
    expect(reducedMotionBlocks(css)).toEqual([' .b { y: 2 } .c { z: 3 } ']);
  });

  // コメントの中の @font-face は数えない
  it('コメントの中の @font-face を拾わない', () => {
    expect(fontFaces('/* @font-face { a } */ @font-face { b }')).toEqual([' b ']);
  });

  // 行のコメントとブロックのコメント（JSX の中の {/* */} も）を消し、コードは残す
  it('TS のコメントを消してコードを残す', () => {
    const src = "// font-brand の説明\nconst a = 'font-brand';\n/* font-brand */ <b>{/* font-brand */}</b>";
    expect(stripTsComments(src)).toBe("\nconst a = 'font-brand';\n <b>{}</b>");
  });
});

describe('書体 Zen Maru Gothic の同梱', () => {
  const css = read(FONT_CSS);
  const faces = fontFaces(css);
  const woff2Files = readdirSync(FONT_DIR).filter((f) => f.endsWith('.woff2'));
  const urls = [...stripCssComments(css).matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1]);

  // @font-face 1 つに woff2 1 つ。数が合わないと、指されないファイルか、無いファイルを指す宣言がある
  it('@font-face の数と woff2 の数が同じで、1 つ以上ある', () => {
    expect(faces.length).toBeGreaterThan(0);
    expect(faces.length).toBe(woff2Files.length);
    expect(urls.length).toBe(faces.length);
  });

  // url() が指すファイルは同じフォルダにあり、同じファイルを 2 回指さない
  it('url() が指すファイルがすべて同じフォルダにある', () => {
    for (const url of urls) {
      expect(url).toMatch(/^\.\/[a-z0-9-]+\.woff2$/);
      expect(existsSync(join(FONT_DIR, url))).toBe(true);
    }
    expect(new Set(urls).size).toBe(urls.length);
  });

  // フォルダの woff2 はすべて CSS から指されている（使わないファイルを同梱しない）
  it('フォルダの woff2 がすべて CSS から指されている', () => {
    const referenced = new Set(urls.map((u) => u.replace(/^\.\//, '')));
    expect(woff2Files.filter((f) => !referenced.has(f))).toEqual([]);
  });

  // 外部の URL を書くと、来館者の端末が外部へ書体を取りに行ってしまう
  it('url() に外部の URL が無い', () => {
    for (const url of urls) {
      expect(url).not.toMatch(/^(https?:)?\/\//);
    }
    expect(stripCssComments(css)).not.toMatch(/https?:|\/\//);
  });

  // 各 @font-face の決まり（書体名・字形・表示の待ち方・分割の範囲・形式）
  it('どの @font-face も決まりの項目を持つ', () => {
    for (const face of faces) {
      expect(face).toMatch(/font-family:\s*'Zen Maru Gothic';/);
      expect(face).toMatch(/font-style:\s*normal;/);
      expect(face).toMatch(/font-display:\s*swap;/);
      expect(face).toMatch(/unicode-range:\s*U\+[0-9A-Fa-f]/);
      expect(face).toMatch(/format\('woff2'\)/);
    }
  });

  // 太さは使う 3 つだけで、3 つとも揃っている
  it('font-weight は 400・500・700 だけで、どれも同じ数の分割を持つ', () => {
    const weights = faces.map((f) => f.match(/font-weight:\s*(\d+);/)?.[1]);
    expect([...new Set(weights)].sort()).toEqual(BUNDLED_WEIGHTS);
    const counts = BUNDLED_WEIGHTS.map((w) => weights.filter((x) => x === w).length);
    expect(new Set(counts).size).toBe(1);
  });

  // ライセンス文は配布元のものを 1 文字も変えずに置く
  it('OFL.txt が配布元のまま置かれている', () => {
    const ofl = read(join(FONT_DIR, 'OFL.txt'));
    expect(ofl.split('\n')[0]).toBe(OFL_FIRST_LINE);
    expect(ofl).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(createHash('sha256').update(readFileSync(join(FONT_DIR, 'OFL.txt'))).digest('hex')).toBe(OFL_SHA256);
  });

  // 書体を当てるのは .font-brand の class だけ
  it('.font-brand が Zen Maru Gothic を指定している', () => {
    expect(stripCssComments(css)).toMatch(/\.font-brand\s*\{\s*font-family:\s*'Zen Maru Gothic',/);
  });
});

describe('書体を当てる所', () => {
  // 来館者画面の layout が書体・ロゴ・来館者画面の CSS を読み込み、<main> に font-brand を付ける
  it('来館者画面の layout が CSS を読み込み、main に font-brand を付ける', () => {
    const layout = read(VISITOR_LAYOUT);
    expect(layout).toContain("import '@/styles/brand/zen-maru-gothic/zen-maru-gothic.css';");
    expect(layout).toContain("import '@/styles/brand/logo-motion.css';");
    expect(layout).toContain("import '@/styles/visitor.css';");
    expect(layout).toMatch(/<main className="[^"]*\bfont-brand\b[^"]*">/);
  });

  // 紹介ページは page で書体とロゴの CSS を読み込み、一番外の要素に font-brand を付ける。
  // 来館者画面だけの CSS（visitor.css）は読み込まない（来館者画面の地図全画面の決まりが載らないように）
  it('紹介ページの page が書体とロゴの CSS を読み込み、一番外の要素に font-brand を付ける', () => {
    const page = read(LANDING_PAGE);
    expect(page).toContain("import '@/styles/brand/zen-maru-gothic/zen-maru-gothic.css';");
    expect(page).toContain("import '@/styles/brand/logo-motion.css';");
    expect(page).not.toContain('visitor.css');
    expect(page).toMatch(/return \(\s*<div className="[^"]*\bfont-brand\b[^"]*">/);
  });

  // 書体とロゴの CSS を読み込むファイルは、決めた一覧と同じだけ（ほかの画面に書体の CSS を載せない）
  it('styles/brand/ を読み込むファイルが一覧と同じ', () => {
    expect(sourcesWhere((code) => code.includes('styles/brand/'))).toEqual([...BRAND_CSS_IMPORTERS].sort());
  });

  // font-brand を付けるファイルも同じ一覧だけ（CSS を読み込まない画面で付けても書体は当たらず、混乱のもとになる）
  it('font-brand を使うファイルが一覧と同じ', () => {
    expect(sourcesWhere((code) => /\bfont-brand\b/.test(code))).toEqual([...BRAND_CSS_IMPORTERS].sort());
  });

  // 紹介ページで使う太さは 400（本文）と 700（font-bold）の 2 つだけ。日本語の書体ファイルは大きいので、
  // 取りに行く太さを増やさない。読み込んで使う来館者画面のピンは font-semibold（600）を使うが、
  // 600 の書体は無く、ブラウザーは 700 を使うので、取りに行く太さは増えない
  it('紹介ページは 400 と 700 以外の太さを使わない', () => {
    const files = [LANDING_PAGE, ...listSources(LANDING_COMPONENTS_DIR).filter((f) => !/\.test\.tsx?$/.test(f))];
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) {
      const code = stripTsComments(read(file));
      expect({ file: relative(SRC_DIR, file), weights: code.match(/\bfont-(thin|extralight|light|medium|semibold|extrabold|black)\b/g) }).toEqual({
        file: relative(SRC_DIR, file),
        weights: null,
      });
    }
  });

  // 管理画面とプライバシーポリシーは端末の標準書体のまま。全体の layout は管理画面も通るので、書体を入れない
  it('全体の layout・管理画面・プライバシーポリシーは brand の CSS も font-brand も使わない', () => {
    const files = [ROOT_LAYOUT, ...listSources(ADMIN_DIR), ...listSources(PRIVACY_DIR)];
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) {
      const src = read(file);
      expect({ file: relative(SRC_DIR, file), brandCss: src.includes('styles/brand/') }).toEqual({
        file: relative(SRC_DIR, file),
        brandCss: false,
      });
      expect({ file: relative(SRC_DIR, file), fontBrand: src.includes('font-brand') }).toEqual({
        file: relative(SRC_DIR, file),
        fontBrand: false,
      });
    }
  });

  // 全体用の CSS に書体を書くと、管理画面にも当たりうる
  it('全体用の globals.css に Zen Maru Gothic が無い', () => {
    expect(read(join(STYLES_DIR, 'globals.css'))).not.toContain('Zen Maru Gothic');
  });
});

describe('開いた直後のロゴの消え方', () => {
  const visitorCss = read(join(STYLES_DIR, 'visitor.css'));
  const motionCss = read(join(STYLES_DIR, 'brand', 'logo-motion.css'));
  const introRule = stripCssComments(visitorCss).match(/\.logo-intro\s*\{([^}]*)\}/)?.[1] ?? '';

  // ロゴが出ている間も消えた後も、下の地図をドラッグ・ピンチできる
  it('.logo-intro は触れても下の地図に届く', () => {
    expect(introRule).toMatch(/pointer-events:\s*none;/);
    expect(stripCssComments(visitorCss)).toMatch(/\.logo-intro \*\s*\{\s*pointer-events:\s*none;\s*\}/);
  });

  // 3 秒跳ねてから 0.5 秒で消える
  it('.logo-intro は 3 秒後に 0.5 秒で消える', () => {
    expect(introRule).toMatch(/animation:\s*logo-intro-out 0\.5s ease-in 3s forwards;/);
  });

  // 消えた後は見えず、触れず、読み上げにも出ない
  it('logo-intro-out は opacity 0 と visibility hidden で終わる', () => {
    const keyframes = stripCssComments(visitorCss).match(/@keyframes logo-intro-out\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? '';
    expect(keyframes).toMatch(/to\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/);
  });

  // 「動きを減らす」設定でもフェードは止めない（止めると消えずに残る）。止めるのは文字の動きだけ
  it('動きを減らす設定ではロゴの文字だけを止め、フェードは止めない', () => {
    const globalsCss = read(join(STYLES_DIR, 'globals.css'));
    for (const block of [visitorCss, motionCss, globalsCss].flatMap(reducedMotionBlocks)) {
      expect(block).not.toContain('logo-intro');
    }
    const motionBlocks = reducedMotionBlocks(motionCss);
    expect(motionBlocks.some((b) => /\.logo-motion \.logo-char\s*\{\s*animation:\s*none;\s*\}/.test(b))).toBe(true);
  });

  // 文字ごとの支点と高さ（SVG の中の style から移したもの）が 7 文字分ある
  it('logo-motion.css に 7 文字分の支点と高さがある', () => {
    for (const cls of ['k1', 'o1', 'k2', 'o2', 'do', 'ko', 'q']) {
      expect(motionCss).toMatch(new RegExp(`\\.logo-${cls}\\{--logo-ox:[\\d.]+px;--logo-oy:[\\d.]+px;--logo-h:[\\d.]+\\}`));
    }
  });
});
