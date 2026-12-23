import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { visitorMetadata } from './visitorMetadata';

// このディレクトリのファイルを読む（export の有無や分岐の書き方は描画の結果では分からないので、ソースの文字列で確かめる）
function readSource(name: string): string {
  return readFileSync(join(__dirname, name), 'utf8');
}

// metadata を export する書き方（const・function・async function・export { } の別名）をすべて拾う。
// page.tsx で metadata を export すると layout の指定より優先され、noindex が外れうる
const METADATA_EXPORT =
  /export\s+(?:async\s+)?(?:function|const|let|var)\s+(?:metadata|generateMetadata)\b|export\s*\{[^}]*\b(?:metadata|generateMetadata)\b[^}]*\}/;

describe('metadata の export を拾う検査の形', () => {
  it.each([
    'export function generateMetadata() { return {}; }',
    'export async function generateMetadata(props) {}',
    'export const metadata = {};',
    'export const generateMetadata = async () => ({});',
    'export { metadata } from "./m";',
    'export { x as metadata };',
  ])('拾う: %s', (source) => {
    expect(source).toMatch(METADATA_EXPORT);
  });

  it.each(['export default function Page() {}', 'const metadata = 1;', 'export const dynamic = "force-dynamic";'])(
    '拾わない: %s',
    (source) => {
      expect(source).not.toMatch(METADATA_EXPORT);
    },
  );
});

describe('来館者画面の noindex', () => {
  it('robots に noindex を指定している（index: false）', () => {
    expect(visitorMetadata.robots).toEqual({ index: false });
  });

  it('layout.tsx が visitorMetadata をそのまま metadata として export している', () => {
    const layout = readSource('layout.tsx');
    expect(layout).toMatch(/import \{ visitorMetadata \} from '\.\/visitorMetadata';/);
    expect(layout).toMatch(/export const metadata = visitorMetadata;/);
  });

  it('page.tsx は metadata を持たない（layout の指定を上書きして noindex を外さない）', () => {
    expect(readSource('page.tsx')).not.toMatch(METADATA_EXPORT);
  });
});

// サーバーとブラウザーの描画をそろえるため、最初の言語はサーバーで要求のヘッダーから決めて渡す
describe('来館者画面の最初の言語', () => {
  it('Accept-Language から言語を決め、VisitorView に initialLocale として渡す', () => {
    const page = readSource('page.tsx');
    expect(page).toContain("pickVisitorLocale((await headers()).get('accept-language'))");
    expect(page).toMatch(/<VisitorView [^>]*initialLocale=\{locale\}/);
  });
});

// デプロイ後の自動確認は、実在しない QR の ID を開いて「200 かつ本文に QRが見つかりません」を検査する。
// noindex の追加でこの応答を変えていないことを、ソースの形で固定する
describe('QR が見つからないときの画面の応答（デプロイ後の確認が依存）', () => {
  const page = readSource('page.tsx');

  it('本文に「QRが見つかりません」を出す', () => {
    expect(page).toContain('<h1 className="text-lg font-bold mb-2">QRが見つかりません</h1>');
    expect(page).toContain('このQRコードは登録されていないか、削除された可能性があります。');
  });

  it('見つからないときも 200 のまま返す（notFound・redirect・エラー応答にしない）', () => {
    expect(page).not.toMatch(/notFound|redirect|permanentRedirect|NextResponse|status\s*[:=]/);
    // 見つからないときの分岐は、画面の描画をそのまま return する
    expect(page).toMatch(/if \(!anchor \|\| !area\) \{[\s\S]*?return \(\s*<div className="mx-auto max-w-3xl p-6">/);
  });

  // 言語を決める前に出す画面なので、日本語の下に英語を添える
  it('日本語の下に、英語の見出しと説明を lang="en" で出す', () => {
    const ja = page.indexOf('QRが見つかりません');
    const en = page.indexOf('<div lang="en"');
    expect(ja).toBeGreaterThan(-1);
    expect(en).toBeGreaterThan(ja);
    expect(page).toContain('QR code not found');
    expect(page).toContain('This QR code is not registered or may have been removed.');
  });

  it('毎回サーバーで描く（DB を読んだ結果をキャッシュしない）', () => {
    expect(page).toContain("export const dynamic = 'force-dynamic';");
  });
});
