/**
 * アクセス解析のタグの部品（LandingAnalytics）を、紹介ページの本体（app/page.tsx）だけが読み込んでいることを見張る試験。
 *
 * 計測するのは紹介ページだけで、プライバシーポリシーにもそう書いている。全体の layout やほかの画面に置いても、
 * 今は middleware の判定でタグは出ないが、置く場所と判定の両方で守り、片方の書き換えだけで計測が広がらないようにする。
 *
 * ソースを構文として読み、部品のファイルを指す文字列を探す。import・再輸出（別名を付けたものも）・動的 import・require の
 * どれも読み込み元を文字列で書くので、書き方ごとに分けずに拾える。コメントの中の名前は数えない。
 * 文字列をつなげて組み立てた読み込み元は拾えない。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_DIR = join(__dirname, '..', '..');
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
// 部品のファイルを指す読み込み元（別名 @/ でも相対でも。拡張子は付けても付けなくてもよい）。
// 大文字と小文字を区別しない環境では綴りが違っても読み込めるので、区別せずに比べる
const COMPONENT_PATH = /(^|\/)LandingAnalytics(\.[cm]?[jt]sx?)?$/i;

/** ソースの中に、部品のファイルを指す文字列があるか */
function referencesLandingAnalytics(source: string, fileName: string): boolean {
  const visit = (node: ts.Node): boolean =>
    (ts.isStringLiteralLike(node) && COMPONENT_PATH.test(node.text)) || (ts.forEachChild(node, visit) ?? false);
  return visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest));
}

/** src の下のソース（試験を除く）。src からのパスを / 区切りで返す */
function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSources(path);
    if (!SOURCE_FILE.test(entry.name) || TEST_FILE.test(entry.name)) return [];
    return [relative(SRC_DIR, path).split(sep).join('/')];
  });
}

describe('LandingAnalytics の読み込み元', () => {
  it('紹介ページの本体（app/page.tsx）だけが読み込む', () => {
    const sources = listSources(SRC_DIR);
    // 走査の範囲が狭まると、ほかの画面の読み込みを見逃したまま通るので、見るべきファイルが入っていることを先に確かめる
    expect(sources).toEqual(
      expect.arrayContaining(['app/layout.tsx', 'app/admin/layout.tsx', 'app/privacy/page.tsx', 'app/g/[anchorId]/page.tsx']),
    );
    const importers = sources.filter((path) => referencesLandingAnalytics(readFileSync(join(SRC_DIR, path), 'utf8'), path));
    expect(importers).toEqual(['app/page.tsx']);
  });
});

// 拾う仕組みが壊れると、上の試験は違反を見逃すので、読み込みの書き方ごとに拾えることを確かめる
describe('読み込みを拾う仕組み', () => {
  it.each([
    ['別名のパスの import', "import LandingAnalytics from '@/components/landing/LandingAnalytics';"],
    ['相対パスの import', "import LandingAnalytics from '../components/landing/LandingAnalytics';"],
    ['違う名前で受ける import', "import Tag from './LandingAnalytics';"],
    ['拡張子付きの import', "import Tag from './LandingAnalytics.tsx';"],
    ['読み込むだけの import', "import '@/components/landing/LandingAnalytics';"],
    ['別名での再輸出', "export { default as Footer } from './LandingAnalytics';"],
    ['すべての再輸出', "export * from './LandingAnalytics';"],
    ['動的 import', "const load = () => import('@/components/landing/LandingAnalytics');"],
    ['テンプレートリテラルの動的 import', 'const load = () => import(`@/components/landing/LandingAnalytics`);'],
    ['next/dynamic', "const Tag = dynamic(() => import('./LandingAnalytics'));"],
    ['require', "const Tag = require('./LandingAnalytics');"],
    ['JSX の中の読み込み', "export default () => <main>{lazy(() => import('./LandingAnalytics'))}</main>;"],
  ])('拾う: %s', (_label, source) => {
    expect(referencesLandingAnalytics(source, 'layout.tsx')).toBe(true);
  });

  it.each([
    ['コメントの中の名前', "// './LandingAnalytics' は使わない\n/* import Tag from './LandingAnalytics'; */\nexport const a = 1;"],
    ['画面の文の中の名前', 'export default () => <p>LandingAnalytics</p>;'],
    ['名前が似た別のファイル', "import { MEASUREMENT_ID } from './landingAnalyticsTag';"],
  ])('拾わない: %s', (_label, source) => {
    expect(referencesLandingAnalytics(source, 'layout.tsx')).toBe(false);
  });
});
