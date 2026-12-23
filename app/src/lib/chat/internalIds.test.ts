import { describe, expect, it } from 'vitest';
import { countInternalIds, replaceInternalIds } from './internalIds';

const names = new Map<string, string | undefined>([
  ['spot_mabc12', '虹の橋トイレ'],
  ['spot_mabc123', '中央広場 $& ATM'],
  ['sp-035', '案内所'],
  ['spot_gone', undefined],
  ['cafe', 'カフェ'],
  ['17', '17番ゲート'],
  ['2F', '2階ホール'],
]);

describe('replaceInternalIds', () => {
  it.each([
    // 文の中の id は登録名にする。括弧の意味は残す
    ['请在咨询处询问。- sp-035 (Information Center)', '请在咨询处询问。- 案内所 (Information Center)'],
    ['spot_mabc12へどうぞ。', '虹の橋トイレへどうぞ。'],
    // 括弧の中の id: 名前がまだ無ければ名前に、もうあれば括弧ごと取り除く
    ['近くのトイレ（spot_mabc12）です。', '近くのトイレ（虹の橋トイレ）です。'],
    ['近くのトイレ (id: spot_mabc12) です。', '近くのトイレ (虹の橋トイレ) です。'],
    ['虹の橋トイレ（id: spot_mabc12）です。', '虹の橋トイレです。'],
    ['虹の橋トイレ (rainbow) [spot_mabc12] is here.', '虹の橋トイレ (rainbow) is here.'],
    // 名前のすぐ横の id は取り除く
    ['spot_mabc12 虹の橋トイレです。', '虹の橋トイレです。'],
    ['虹の橋トイレ id: spot_mabc12 です。', '虹の橋トイレ です。'],
    // 登録名の分からない id は取り除く
    ['窓口（spot_gone）へ。spot_gone', '窓口へ。'],
    // 登録名の記号は置き換えの記法として読まない。長い id を短い id と取り違えない
    ['spot_mabc123 と (spot_mabc123)', '中央広場 $& ATM と (中央広場 $& ATM)'],
  ])('%s', (text, expected) => {
    expect(replaceInternalIds(text, names)).toBe(expected);
  });

  it('id の無い文・似た文字列・エリアに無い id・ふつうの語と同じ id は、そのまま', () => {
    for (const text of [' カフェ (cafe) は sp-03 と sp-0355 の隣。 ', 'xsp-035 / spot_mabc1234', '(ATM) 9:00', '17時まで、2F (17)', '']) {
      expect(replaceInternalIds(text, names)).toBe(text);
    }
    // 直す id がほかにあるときも、似た文字列には触らない
    expect(replaceInternalIds('sp-03 (sp-036) cafe sp-035', names)).toBe('sp-03 (sp-036) cafe 案内所');
  });
});

// リンクの中の id を名前に変えると、リンクが開けなくなる
describe('URL・メールアドレスの中の id', () => {
  const links = [
    'https://example.jp/spots/spot_mabc12',
    'https://example.jp/?spot=spot_mabc12&x=(sp-035)#sp-035',
    'www.example.jp/spot_mabc12',
    'example.jp/spots/spot_mabc12',
    'sp-035@example.jp',
    'info@sp-035.example.jp',
    'mailto:info+sp-035@example.jp',
  ];

  it.each(links)('%s は変えず、数えない', (link) => {
    for (const text of [link, `詳しくは${link}をご覧ください。`, `See (${link}).`, `[${link}]`]) {
      expect(replaceInternalIds(text, names)).toBe(text);
      expect(countInternalIds(text, names)).toBe(0);
    }
  });

  it.each(links)('%s の外にある id は、前でも後ろでも置き換える', (link) => {
    const text = `spot_mabc12へ。${link} の隣は sp-035、近く（sp-035）。`;
    expect(replaceInternalIds(text, names)).toBe(`虹の橋トイレへ。${link} の隣は 案内所、近く（案内所）。`);
    expect(countInternalIds(text, names)).toBe(3);
  });

  it('リンクの文字の部分は置き換え、リンク先は変えない', () => {
    expect(replaceInternalIds('[spot_mabc12](https://example.jp/spot_mabc12)', names)).toBe(
      '[虹の橋トイレ](https://example.jp/spot_mabc12)'
    );
  });

  it('リンクでない記号の並びは、リンクとみなさない', () => {
    expect(replaceInternalIds('案内: @sp-035 / A.sp-035 / sp-035.Next?', names)).toBe('案内: @案内所 / A.案内所 / 案内所.Next?');
  });

  it('長い文字の並びでも、読み取りに時間がかからない', () => {
    const started = performance.now();
    for (const part of ['a', 'a.', 'a-', 'a@', '://', 'a://', 'sp-035 ', '(']) {
      const text = `${part.repeat(Math.ceil(20_000 / part.length))} sp-035`;
      replaceInternalIds(text, names);
      countInternalIds(text, names);
    }
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe('countInternalIds', () => {
  it('エリアにある id と完全に同じ語だけを数える', () => {
    expect(countInternalIds('sp-035、(spot_gone) sp-035 cafe sp-0351', names)).toBe(3);
    expect(countInternalIds('案内所へどうぞ', names)).toBe(0);
  });
});
