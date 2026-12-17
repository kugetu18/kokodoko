import { describe, expect, it } from 'vitest';
import { otherVisitorLocale, pickVisitorLocale } from './visitorLang';

describe('pickVisitorLocale（端末の言語の設定から、最初の言語を選ぶ）', () => {
  // 日本語の端末は日本語、英語の端末は英語。地域の違いは見ない
  it.each([
    ['ja-JP', 'ja'],
    ['ja', 'ja'],
    ['JA-jp', 'ja'],
    ['en-US', 'en'],
    ['en-GB,en;q=0.9', 'en'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // 日本語も英語も無い端末は、英語
  it.each([
    ['zh-CN', 'en'],
    ['zh-CN,zh;q=0.9', 'en'],
    ['ko-KR,ko;q=0.9', 'en'],
    ['zh-Hant-TW, *;q=0.1', 'en'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // q の値で順位を付け、日本語と英語のうち上のほうを選ぶ
  it.each([
    ['ja;q=0.5,en', 'en'],
    ['en;q=0.5,ja', 'ja'],
    ['zh-CN,ja;q=0.8,en;q=0.7', 'ja'],
    ['zh-CN,en;q=0.8,ja;q=0.7', 'en'],
    ['ko, en-US;q=0.9, ja-JP;q=0.95', 'ja'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // 同じ q なら、ヘッダーの前にあるほう
  it.each([
    ['ja,en', 'ja'],
    ['en,ja', 'en'],
    ['en;q=0.8,ja;q=0.8', 'en'],
  ])('同じ q: %s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // q=0 は「受け入れない」なので、その言語は無いのと同じ
  it.each([
    // ほかに言語が無いので、手がかりが無いのと同じく日本語
    ['en;q=0', 'ja'],
    ['en;q=0.000', 'ja'],
    ['en;q=0,ja;q=0.1', 'ja'],
    ['ja;q=0,en;q=0.1', 'en'],
    // 日本語を受け入れない中国語の端末は、英語
    ['zh-CN,ja;q=0', 'en'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // 手がかりが無いときは日本語（無い・空・「*」だけ）
  it.each([
    [undefined, 'ja'],
    [null, 'ja'],
    ['', 'ja'],
    ['   ', 'ja'],
    ['*', 'ja'],
    ['*;q=0.5', 'ja'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // 壊れた値は読まない。読める項目が残らなければ日本語
  it.each([
    [',,,;;;', 'ja'],
    ['日本語', 'ja'],
    ['en;q=abc', 'ja'],
    ['en;q=1.5', 'ja'],
    ['en;q=-1', 'ja'],
    ['en;q=', 'ja'],
    ['en_US', 'ja'],
    ['toolonglanguage', 'ja'],
    // 壊れた項目だけを外し、読める項目で選ぶ
    ['en;q=abc,ja;q=0.5', 'ja'],
    ['!!!,en-US', 'en'],
  ])('%s → %s', (header, expected) => {
    expect(pickVisitorLocale(header)).toBe(expected);
  });

  // q 以外の付記は見ない
  it('q 以外の付記があっても読む', () => {
    expect(pickVisitorLocale('en;foo=bar')).toBe('en');
    expect(pickVisitorLocale('ja;level=1;q=0.5, en;q=0.4')).toBe('ja');
  });
});

describe('otherVisitorLocale（切り替え先の言語）', () => {
  it('日本語なら英語、英語なら日本語', () => {
    expect(otherVisitorLocale('ja')).toBe('en');
    expect(otherVisitorLocale('en')).toBe('ja');
  });
});
