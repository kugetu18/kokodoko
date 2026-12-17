import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnchorPoint, Area } from '@/lib/types';
import VisitorView from '../VisitorView';
import LanguageSwitch from './LanguageSwitch';

// 何もしない切り替え（静的な描画では押されない）
const noop = () => {};

describe('LanguageSwitch（言語の切り替えボタン）', () => {
  // 日本語の画面では、切り替え先の英語を英語で出し、英語の lang を付ける
  it('日本語のときは「English」と、英語の読み上げ', () => {
    const html = renderToStaticMarkup(createElement(LanguageSwitch, { locale: 'ja', onChange: noop }));
    expect(html).toContain('lang="en"');
    expect(html).toContain('aria-label="Switch to English"');
    expect(html).toContain('>English</button>');
    expect(html).not.toContain('disabled=""');
  });

  // 英語の画面では、切り替え先の日本語を日本語で出し、日本語の lang を付ける
  it('英語のときは「日本語」と、日本語の読み上げ', () => {
    const html = renderToStaticMarkup(createElement(LanguageSwitch, { locale: 'en', onChange: noop }));
    expect(html).toContain('lang="ja"');
    expect(html).toContain('aria-label="日本語に切り替える"');
    expect(html).toContain('>日本語</button>');
  });

  // 押せる範囲が 44px 四方以上で、キーボードのフォーカスが見えること（class で確かめる）
  it('押せる範囲とフォーカスの印', () => {
    const html = renderToStaticMarkup(createElement(LanguageSwitch, { locale: 'ja', onChange: noop }));
    expect(html).toContain('type="button"');
    expect(html).toContain('min-w-[44px] h-11');
    expect(html).toContain('focus-visible:ring-2');
  });

  // 録音中などは押せなくする
  it('disabled を渡すと押せない', () => {
    const html = renderToStaticMarkup(
      createElement(LanguageSwitch, { locale: 'ja', onChange: noop, disabled: true }),
    );
    expect(html).toContain('disabled=""');
  });
});

describe('VisitorView の最初の言語', () => {
  const area: Area = { id: 'area-1', name: '本館' } as Area;
  const anchor: AnchorPoint = {
    id: 'anchor-1',
    areaId: 'area-1',
    label: '1Fインフォメーション',
    position: { x: 0.5, y: 0.5 },
    createdAt: 0,
  };

  // サーバーで決めた言語で、最初から描く（ブラウザーで描き直してもずれない）
  it('英語を渡すと、英語の lang と英語の文字で描く', () => {
    const html = renderToStaticMarkup(
      createElement(VisitorView, { area, anchor, spots: [], initialLocale: 'en' }),
    );
    expect(html).toMatch(/^<div class="[^"]*" lang="en">/);
    expect(html).toContain('placeholder="Search here"');
    expect(html).toContain('aria-label="日本語に切り替える"');
    expect(html).not.toContain('ここで検索');
  });

  it('日本語を渡すと、日本語の lang と日本語の文字で描く', () => {
    const html = renderToStaticMarkup(
      createElement(VisitorView, { area, anchor, spots: [], initialLocale: 'ja' }),
    );
    expect(html).toMatch(/^<div class="[^"]*" lang="ja">/);
    expect(html).toContain('placeholder="ここで検索"');
    expect(html).toContain('aria-label="Switch to English"');
  });
});
