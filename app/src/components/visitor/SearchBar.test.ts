import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MAX_MESSAGE_LENGTH } from '@/lib/chat/constants';
import SearchBar from './SearchBar';

// 入力モード（結果が無い状態）の検索バーを描く。送信や切り替えは使わないので、何もしない関数を渡す
function renderInputMode(): string {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(SearchBar, {
      value: '',
      onChange: noop,
      onSubmit: noop,
      resultQuery: null,
      onBack: noop,
      onClear: noop,
      locale: 'ja',
      onLocaleChange: noop,
    }),
  );
}

describe('SearchBar（質問の入力欄）の文字数の上限', () => {
  // 画面の入力欄の上限が、サーバーが受け付ける上限（超えると 400）とずれないことの確かめ
  it('入力欄の maxlength は、サーバーの上限（MAX_MESSAGE_LENGTH）と同じ値', () => {
    const input = renderInputMode().match(/<input[^>]*>/);
    expect(input).not.toBeNull();
    expect(input![0]).toContain(`maxLength="${MAX_MESSAGE_LENGTH}"`);
  });
});
