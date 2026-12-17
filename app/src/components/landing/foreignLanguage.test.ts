import { describe, expect, it } from 'vitest';
import { FOREIGN_LANGUAGE_FEATURES } from './foreignLanguage';

// 帯に使ってよい色の class（製品の 4 色。tailwind.config.ts の brand-* の名前）
const ACCENTS = ['bg-brand-aqua', 'bg-brand-orange', 'bg-brand-pink', 'bg-brand-green'];

// 言い切りや、確かめていない範囲まで含むように読める言い方
const OVERSTATEMENTS = ['必ず', 'すべて', '全て', '多言語', 'どの言語', 'あらゆる', '世界中'];

// 文に出してよい「〜語」の言い方。チャットで確かめたのは英語・中国語・韓国語だけなので、ほかの言語の名前は載せない
const ALLOWED_LANGUAGE_WORDS = ['日本語', '英語', '中国語', '韓国語', '外国語', '言語'];

// 「〜語」の言葉を抜き出す。漢字と片仮名が続いた後ろの「語」まで（ひらがなと「・」で区切る）
function extractLanguageWords(text: string): string[] {
  return text.match(/[\p{Script=Han}\p{Script=Katakana}]{1,8}語/gu) ?? [];
}

const allTexts = FOREIGN_LANGUAGE_FEATURES.flatMap((f) => [f.title, f.body]);

describe('外国語のカードの文', () => {
  // 「できること」の 4 枚に足すと 6 枚になり、2 列で余らない。見出しが重なると React の key も重なる
  it('カードは 2 枚で、見出しが重ならない', () => {
    expect(FOREIGN_LANGUAGE_FEATURES).toHaveLength(2);
    expect(new Set(FOREIGN_LANGUAGE_FEATURES.map((f) => f.title)).size).toBe(FOREIGN_LANGUAGE_FEATURES.length);
  });

  // 帯の色は製品の色の名前だけ（値を直接書くと、色の決まりから外れる）
  it('帯の色は製品の 4 色のどれか', () => {
    for (const feature of FOREIGN_LANGUAGE_FEATURES) {
      expect(ACCENTS).toContain(feature.accent);
    }
  });

  it('文が空でない', () => {
    for (const text of allTexts) {
      expect(text.trim()).not.toBe('');
    }
  });

  // 「〜語」と書いた言葉は、確かめた 3 つの言語と、言語の総称だけ（確かめていない言語の名前が混ざらない）
  it('言語の名前は、確かめた範囲だけ', () => {
    const words = allTexts.flatMap(extractLanguageWords);
    expect(words.length).toBeGreaterThan(0);
    for (const word of words) {
      expect(ALLOWED_LANGUAGE_WORDS).toContain(word);
    }
  });

  // 抜き出しが片仮名を含む言語名も見つけること（見つけられないと、足された言語名に気づけない）
  it('抜き出しは、片仮名を含む言語名も見つける', () => {
    expect(extractLanguageWords('フランス語・スペイン語・タイ語で聞けます')).toEqual(['フランス語', 'スペイン語', 'タイ語']);
    // 今の文にある言い方は、ひらがなの前で区切れて、総称のまま取れる
    expect(extractLanguageWords('その言語で答えます。外国語でも聞ける')).toEqual(['言語', '外国語']);
  });

  // 言い切りの言い方が、どの文にも無い
  it.each(OVERSTATEMENTS)('「%s」と書かない', (phrase) => {
    for (const text of allTexts) {
      expect(text).not.toContain(phrase);
    }
  });
});
