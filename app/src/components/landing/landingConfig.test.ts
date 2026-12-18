import { describe, expect, it } from 'vitest';
import { generateId } from '@/lib/id';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTACT_URL } from '@/app/privacy/operatorInfo';
import { DEMO_ANCHOR_ID, LANDING_GITHUB_URL, demoAnchorHref, demoAnchorQrUrl, isValidAnchorId } from './landingConfig';

describe('isValidAnchorId', () => {
  // アプリが作る ID の形（接頭辞_英数字）と、手で作る英大文字・ハイフン入りの ID を受け付ける
  it.each([
    ['anchor_m3k2abc4d5e6'],
    ['demo-zoo-01'],
    ['ABC_def-123'],
    ['a'],
    ['a'.repeat(64)],
  ])('%s は正しい', (value) => {
    expect(isValidAnchorId(value)).toBe(true);
  });

  it('generateId で作った ID は正しい', () => {
    expect(isValidAnchorId(generateId('anchor'))).toBe(true);
  });

  // パスや URL を組み替えられる文字、空、長すぎる値は通さない
  it.each([
    [''],
    ['a'.repeat(65)],
    ['../admin'],
    ['a/b'],
    ['a.b'],
    ['a b'],
    [' anchor_1'],
    ['anchor_1\n'],
    ['%2Fadmin'],
    ['a?x=1'],
    ['a#top'],
    ['https://example.com'],
    ['//example.com'],
    ['あいう'],
  ])('%j は正しくない', (value) => {
    expect(isValidAnchorId(value)).toBe(false);
  });
});

describe('demoAnchorHref', () => {
  it('正しい ID なら /g/<ID> を返す', () => {
    expect(demoAnchorHref('demo-zoo-01')).toBe('/g/demo-zoo-01');
  });

  it('空の ID なら null（リンクを出さない）', () => {
    expect(demoAnchorHref('')).toBeNull();
  });

  it('形が合わない ID なら null（リンクを出さない）', () => {
    expect(demoAnchorHref('../admin')).toBeNull();
    expect(demoAnchorHref('a/b')).toBeNull();
  });
});

describe('DEMO_ANCHOR_ID の値', () => {
  // 設定した値の形が誤っているとリンクが黙って消えるので、正しい形であることを確かめる
  it('正しい形の ID', () => {
    expect(DEMO_ANCHOR_ID).not.toBe('');
    expect(isValidAnchorId(DEMO_ANCHOR_ID)).toBe(true);
  });

  it('引数を省くと DEMO_ANCHOR_ID から /g/<ID> を作る', () => {
    expect(demoAnchorHref()).toBe(`/g/${DEMO_ANCHOR_ID}`);
  });
});

describe('demoAnchorQrUrl', () => {
  // https の正しい origin なら、リンク先のパスを続けた絶対 URL にする（リンクと同じリンク先から作る）
  it('https の origin なら <origin>/g/<ID> を返す', () => {
    expect(demoAnchorQrUrl('https://app.example.com', '/g/demo-zoo-01')).toBe('https://app.example.com/g/demo-zoo-01');
  });

  it('ポート付きの https の origin でも作る', () => {
    expect(demoAnchorQrUrl('https://app.example.com:8443', '/g/demo-zoo-01')).toBe(
      'https://app.example.com:8443/g/demo-zoo-01',
    );
  });

  it('リンク先を省くと DEMO_ANCHOR_ID のリンク先から作る', () => {
    expect(demoAnchorQrUrl('https://app.example.com')).toBe(`https://app.example.com${demoAnchorHref()}`);
  });

  // 公開元 URL が無い・形が正しくない・http（読んだスマートフォンから開けないことがある）なら、QR を出さない
  it.each([
    ['未設定', undefined],
    ['空文字', ''],
    ['ループバックの http', 'http://localhost:3000'],
    ['127.0.0.1 の http', 'http://127.0.0.1:8081'],
    ['http の外部ホスト', 'http://app.example.com'],
    ['末尾スラッシュ', 'https://app.example.com/'],
    ['パス付き', 'https://app.example.com/lp'],
    ['URL でない', 'app.example.com'],
    ['javascript: の URL', 'javascript:alert(1)'],
  ])('%s なら null', (_name, origin) => {
    expect(demoAnchorQrUrl(origin, '/g/demo-zoo-01')).toBeNull();
  });

  // リンクが出ないとき（ID が空か形の誤り）は、QR も出さない
  it('リンク先が null なら null', () => {
    expect(demoAnchorQrUrl('https://app.example.com', null)).toBeNull();
    expect(demoAnchorQrUrl('https://app.example.com', demoAnchorHref(''))).toBeNull();
  });
});

describe('LANDING_GITHUB_URL', () => {
  // 紹介ページは privacy の値を読み込めないので、同じリポジトリを指す 2 つの定数が食い違わないことをここで確かめる
  it('末尾に /issues を足すと、プライバシーポリシーの問い合わせ先と同じになる', () => {
    expect(`${LANDING_GITHUB_URL}/issues`).toBe(CONTACT_URL);
  });

  it('リポジトリのトップを指す https の URL（末尾スラッシュ・パス・クエリ無し）', () => {
    expect(LANDING_GITHUB_URL).toMatch(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
  });
});

// TSX は試験から読み込めないので、ページのソースの形で確かめる
describe('紹介ページ（page.tsx）のリンクと文言', () => {
  const page = readFileSync(join(__dirname, '..', '..', 'app', 'page.tsx'), 'utf8');

  it('フッターの GitHub のリンクは、新しいタブで開き rel を付ける', () => {
    expect(page).toContain('href={LANDING_GITHUB_URL}');
    expect(page).toMatch(/href=\{LANDING_GITHUB_URL\}\s+target="_blank"\s+rel="noopener noreferrer"/);
  });

  // 節の境目は、ページ内の注釈コメントで切る（最初の節 / 動く見本の節）
  const heroSection = page.slice(page.indexOf('{/* はじめ'), page.indexOf('{/* 動く見本'));
  const demoSection = page.slice(page.indexOf('{/* 動く見本'), page.indexOf('{/* できること'));

  it('デモのボタンは最初の節に 1 つだけ置き、動く見本の節には置かない', () => {
    expect(page.match(/href=\{demoHref\}/g)).toHaveLength(1);
    expect(heroSection).toContain('href={demoHref}');
    expect(heroSection).toContain('デモの画面をひらく');
    expect(demoSection).not.toContain('href={demoHref}');
    // 切り出した部品が残っていると、ボタンが 2 つに戻りやすい
    expect(page).not.toMatch(/DemoButton|DemoLink/);
  });

  it('デモの入口の添え書きは、止めている理由を述べ、最初の節のボタンと同じ囲みの中に置く', () => {
    const note = 'デモの AI の応答は、費用を抑えるため、ふだんは止めています。';
    expect(page.split(note)).toHaveLength(2);
    expect(page).not.toContain('休止中のことがあります');
    const guarded = heroSection.slice(heroSection.indexOf('{demoHref !== null && ('));
    expect(guarded).toContain(note);
    expect(guarded.indexOf('href={demoHref}')).toBeLessThan(guarded.indexOf(note));
  });

  it('QR は動く見本の節に置き、QR が出るときだけ出す。狭い幅では枠ごと隠す', () => {
    expect(demoSection).toContain('{demoQrUrl !== null && <DemoQrPanel url={demoQrUrl} />}');
    expect(heroSection).not.toContain('DemoQr');
    const panel = page.slice(page.indexOf('function DemoQrPanel'));
    // 枠（クリーム色の囲み）と同じ要素に hidden と md:flex を付ける。中身だけを隠すと、狭い幅で空の枠が残る
    expect(panel).toMatch(/className="[^"]*\bhidden\b[^"]*\bbg-brand-cream\b[^"]*\bmd:flex\b[^"]*"/);
  });
});
