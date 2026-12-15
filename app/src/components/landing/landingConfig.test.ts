import { describe, expect, it } from 'vitest';
import { generateId } from '@/lib/id';
import { DEMO_ANCHOR_ID, demoAnchorHref, demoAnchorQrUrl, isValidAnchorId } from './landingConfig';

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
