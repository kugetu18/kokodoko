import { describe, expect, it } from 'vitest';
import { detectLanguage } from './language';

const names = ['Moonlight Café', 'ムーンライトカフェ', 'Galaxy Coaster', '正面ゲート', "Pirate's Grill"];

describe('detectLanguage', () => {
  it.each([
    ['日本語の文中に英語名がある回答は ja', 'Moonlight Café は正面ゲートから歩いてすぐの場所にあります。', 'ja'],
    ['純粋な英語は en', 'The nearest restroom is next to the main gate.', 'en'],
    ['英語の回答に英語名があっても en', 'Please go to Galaxy Coaster, it is near the main gate.', 'en'],
    ['中国語（簡体字、仮名なし）は zh', '最近的洗手间在中央广场旁边。', 'zh'],
    ['韓国語は ko', '가장 가까운 화장실은 정문 옆에 있습니다.', 'ko'],
    ['片仮名の名前だけが残る中国語の回答も、名前を除けば zh', '请前往ムーンライトカフェ。', 'zh'],
    ['空は unknown', '', 'unknown'],
    ['数字と記号だけも unknown', '①② 123 !?', 'unknown'],
  ])('%s', (_label, text, expected) => {
    expect(detectLanguage(text, { stripNames: names })).toBe(expected);
  });

  it('名前を除かないと、英語名ばかりの短い日本語回答は英語寄りに数えられる', () => {
    const text = 'Moonlight Café と Galaxy Coaster です';
    expect(detectLanguage(text, { stripNames: names })).toBe('ja');
    expect(detectLanguage(text)).not.toBe('ja');
  });

  // 敵対的レビュー（指摘 4）で誤判定を再現した入力
  it.each([
    ['曲がった引用符の名前（データ側は直線の引用符）', 'Pirate’s Grillです。'],
    ['大文字小文字が違う名前', 'GALAXY COASTERはこちら'],
  ])('%s が残る短い日本語の回答は ja', (_label, text) => {
    expect(detectLanguage(text, { stripNames: names })).toBe('ja');
  });

  it('かなが 1 文字でもあれば en にしない（名前を除けなかった場合でも）', () => {
    expect(detectLanguage('Pirate’s Grillです。')).not.toBe('en');
    expect(detectLanguage('GALAXY COASTERはこちら')).not.toBe('en');
  });

  it('中国語の回答に片仮名の語が 2 文字以上残っても ja にしない（zh か mixed）', () => {
    const result = detectLanguage('最近的洗手间是トイレ（东门）', { stripNames: names });
    expect(['zh', 'mixed']).toContain(result);
    expect(result).toBe('zh');
  });

  it('平仮名が多ければ zh にしない', () => {
    expect(detectLanguage('東門の近くです')).toBe('ja');
  });

  it('全角英字も NFKC で正規化して数える', () => {
    expect(detectLanguage('Ｗｈｅｒｅ ｉｓ ｔｈｅ ｒｅｓｔｒｏｏｍ')).toBe('en');
  });
});
