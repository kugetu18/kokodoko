import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import NotFound from './not-found';

// 描画の指定とリンクの部品の種類は、描画した結果には現れないので、ソースの形で確かめる
describe('404 の画面（not-found.tsx）', () => {
  const source = readFileSync(join(__dirname, 'not-found.tsx'), 'utf8');

  // ビルド時に作り置きした HTML には、応答ごとに変わる CSP の nonce を埋め込めず、script が動かなくなる。
  // 行の先頭から比べて、コメントに書いただけのものを数えない
  it('要求のたびに描画する（force-dynamic）', () => {
    expect(source).toMatch(/^export const dynamic = 'force-dynamic';$/m);
  });

  // CSP はページごとに違い、画面内だけの切り替えでは前のページのものが残るので、ページ全体を読み込み直す素の a にする
  it('トップへの導線は素の a で、next/link を使わない', () => {
    expect(source).not.toMatch(/from ['"]next\/link['"]/);
    expect(source).not.toContain('<Link');
    expect(source.match(/<a href="\/"/g)).toHaveLength(1);
  });

  // nonce の付かない <style> は CSP の違反になる
  it('トップへのリンクを出し、<style> 要素と style 属性を使わない', () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).toContain('href="/"');
    expect(html).toContain('トップへ戻る');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('style=');
  });
});
