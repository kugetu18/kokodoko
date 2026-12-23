import { describe, expect, it } from 'vitest';
import {
  countNonPlaceQuestions,
  groupNoHitChats,
  NO_HIT_GROUP_LIMIT,
  normalizeNoHitQuestion,
  splitNoHitGroups,
  takeTopNoHitGroups,
  type NoHitGroup,
} from '@/components/admin/operations/noHitGroups';
import type { ChatLogEntry } from '@/lib/ops/types';

// 試験用の記録を作る。時刻は分で指定し、大きいほど新しい。
let seq = 0;
function entry(
  userMessage: string | undefined,
  minute: number,
  extra: Partial<ChatLogEntry> = {},
): ChatLogEntry {
  seq += 1;
  return {
    insertId: `id-${String(seq).padStart(4, '0')}`,
    timestamp: new Date(Date.UTC(2026, 11, 1, 0, minute)),
    severity: 'INFO',
    event: 'chat.answer_generated',
    areaId: 'area-a',
    userMessage,
    ...extra,
  };
}

// まとまりを比べやすい形（まとめた形・エリア・回数）にする。
function summary(groups: NoHitGroup[]): Array<[string | null, string | undefined, number]> {
  return groups.map((g) => [g.normalizedText, g.areaId, g.count]);
}

describe('normalizeNoHitQuestion', () => {
  // 表記のそろえ方
  it('全角と半角・大文字と小文字・？・空白の違いをそろえる', () => {
    expect(normalizeNoHitQuestion('ＷｉＦｉ')).toBe('wifi');
    expect(normalizeNoHitQuestion('Wi-Fi')).toBe('wifi');
    expect(normalizeNoHitQuestion('Ｗｉ－Ｆｉ')).toBe('wifi');
    expect(normalizeNoHitQuestion('ﾄｲﾚはどこ')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレ はどこ ですか？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('「トイレ」、どこ。')).toBe('トイレ');
  });

  it('長音「ー」・「々」・濁点と半濁点を記号として消さない', () => {
    expect(normalizeNoHitQuestion('コーヒー')).toBe('コーヒー');
    expect(normalizeNoHitQuestion('時々')).toBe('時々');
    expect(normalizeNoHitQuestion('ｶﾞｲﾄﾞ')).toBe('ガイド');
    expect(normalizeNoHitQuestion('ﾊﾟﾝ')).toBe('パン');
    expect(normalizeNoHitQuestion('ｺｰﾋｰ')).toBe('コーヒー');
  });

  // 決まり文句の 1 つずつ（外したあとがすべて「トイレ」になる）
  it.each([
    'トイレを教えて',
    'トイレ教えて',
    'トイレを教えてください',
    'トイレを教えて下さい',
    'トイレですか',
    'トイレでしょうか',
    'トイレはどこ',
    'トイレどこ',
    'トイレはどちら',
    'トイレはどこに',
    'トイレはどこで',
    'トイレはどこにありますか',
    'トイレはどこにあります',
    'トイレはどこにある',
    'トイレはどこですか',
    'トイレはどこでしょうか',
    'トイレはありますか',
    'トイレはあります',
    'トイレはある',
    'トイレはありませんか',
    'トイレありますか',
  ])('決まり文句を外す: %s → トイレ', (text) => {
    expect(normalizeNoHitQuestion(text)).toBe('トイレ');
  });

  it('質問の種類を表す語（いくら・何時）は残す', () => {
    expect(normalizeNoHitQuestion('駐車場はいくらですか')).toBe('駐車場はいくら');
    expect(normalizeNoHitQuestion('駐車場はどこですか')).toBe('駐車場');
    expect(normalizeNoHitQuestion('何時まで開いていますか')).toBe('何時まで開いていますか');
    expect(normalizeNoHitQuestion('いるかショーは何時から')).toBe('いるかショーは何時から');
  });

  it('末尾の「か」だけは外さない（「いるかはどこ」は「いるか」）', () => {
    expect(normalizeNoHitQuestion('いるかはどこ')).toBe('いるか');
    expect(normalizeNoHitQuestion('いるか')).toBe('いるか');
  });

  it('「ありますか」の決まりで語の一部まで外さない', () => {
    // 決まり文句は 1 回ずつしか外さないので、「ねどこ」の「どこ」は残る
    expect(normalizeNoHitQuestion('ねどこはどこ')).toBe('ねどこ');
    expect(normalizeNoHitQuestion('ねどこはありますか')).toBe('ねどこ');
    // 「いくら」「何時」は「ありますか」と一緒に外さない
    expect(normalizeNoHitQuestion('駐車場はいくらありますか')).toBe('駐車場はいくら');
    expect(normalizeNoHitQuestion('何時までありますか')).toBe('何時まで');
    // 「ありますか」の前の語（多目的・パスワード）は残る
    expect(normalizeNoHitQuestion('多目的トイレはありますか')).toBe('多目的トイレ');
    expect(normalizeNoHitQuestion('Wi-Fiのパスワードはありますか')).toBe('wifiのパスワード');
    // 「ですか」を先に外すので、「〜があるでしょうか」の「ある」と前の「が」も外れる
    expect(normalizeNoHitQuestion('トイレがあるでしょうか')).toBe('トイレ');
    // 決まり文句と一緒に「は」を外した後は、語の末尾の「が」「って」を重ねて外さない
    expect(normalizeNoHitQuestion('まんがはありますか')).toBe('まんが');
    expect(normalizeNoHitQuestion('しょうがはどこ')).toBe('しょうが');
    expect(normalizeNoHitQuestion('きってはありますか')).toBe('きって');
  });

  it('よくある書き方（末尾の「は」「が」「って」・「の場所」）を同じ形にそろえる', () => {
    expect(normalizeNoHitQuestion('トイレは？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレが？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレって？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレがありますか')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレがある？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレってどこ')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレがあるか教えて')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレはどこか教えて')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレの場所は？')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレの場所を教えてください')).toBe('トイレ');
    expect(normalizeNoHitQuestion('トイレの場所はどこですか')).toBe('トイレ');
    // 質問の種類を表す語の後の「は」は外すが、語そのものは残る
    expect(normalizeNoHitQuestion('駐車場代は？')).toBe('駐車場代');
    expect(normalizeNoHitQuestion('閉館時間は？')).toBe('閉館時間');
    expect(normalizeNoHitQuestion('いるかって？')).toBe('いるか');
    // 「場所」だけ・「の」の無い「場所」は外さない
    expect(normalizeNoHitQuestion('車を停める場所')).toBe('車を停める場所');
  });

  it('末尾の「は」「が」「って」は 1 回だけ外す', () => {
    expect(normalizeNoHitQuestion('トイレはは？')).toBe('トイレは');
    expect(normalizeNoHitQuestion('トイレはがありますか')).toBe('トイレは');
  });

  it('末尾がもともと「は」「が」「って」の語は、決まり文句が無いと 1 文字外れる（今の動きを固定する）', () => {
    expect(normalizeNoHitQuestion('まんが？')).toBe('まん');
    expect(normalizeNoHitQuestion('あさって')).toBe('あさ');
    expect(normalizeNoHitQuestion('こんにちは')).toBe('こんにち');
    // 「が」を「ありますか」と一緒に外すので、「まんがありますか」も「まん」になる
    expect(normalizeNoHitQuestion('まんがありますか')).toBe('まん');
  });

  it('外して空になる質問は、外す前の形を使う', () => {
    expect(normalizeNoHitQuestion('どこ？')).toBe('どこ');
    expect(normalizeNoHitQuestion('ありますか')).toBe('ありますか');
    expect(normalizeNoHitQuestion('ある？')).toBe('ある');
    expect(normalizeNoHitQuestion('教えてください')).toBe('教えてください');
    expect(normalizeNoHitQuestion('どこですか')).toBe('どこ');
    expect(normalizeNoHitQuestion('は？')).toBe('は');
    expect(normalizeNoHitQuestion('って')).toBe('って');
    expect(normalizeNoHitQuestion('の場所')).toBe('の場所');
  });

  it('数字と数字の間の記号は残し、意味の違う記号どうしは区別する', () => {
    const forms = ['1-2階', '12階', '1.5階', '15階', '10:30', '1030', '1/2', '1~2', '1,2階', '1・2階'].map(
      (t) => normalizeNoHitQuestion(t),
    );
    expect(forms).toEqual(['1-2階', '12階', '1.5階', '15階', '10:30', '1030', '1/2', '1~2', '1,2階', '1・2階']);
    expect(new Set(forms).size).toBe(forms.length);
    // 数字の間に無い記号は、今までどおり消す
    expect(normalizeNoHitQuestion('10:30はどこ')).toBe('10:30');
    expect(normalizeNoHitQuestion('2階-トイレ')).toBe('2階トイレ');
    expect(normalizeNoHitQuestion('#1')).toBe('1');
  });

  it.each([
    // ハイフンの仲間（全角・マイナス・ダッシュ・長音）
    ['１－２階', '1-2階'],
    ['1−2階', '1-2階'],
    ['1‐2階', '1-2階'],
    ['1‒2階', '1-2階'],
    ['1–2階', '1-2階'],
    ['1—2階', '1-2階'],
    ['1―2階', '1-2階'],
    ['1ー2階', '1-2階'],
    ['1ｰ2階', '1-2階'],
    ['1 - 2階', '1-2階'],
    // 波ダッシュの仲間
    ['1〜2', '1~2'],
    ['1～2', '1~2'],
    ['1∼2', '1~2'],
    // コロン・斜線・小数点・中黒・読点の仲間
    ['10：30', '10:30'],
    ['10∶30', '10:30'],
    ['1／2', '1/2'],
    ['1∕2', '1/2'],
    ['1⁄2', '1/2'],
    ['1．5階', '1.5階'],
    ['1･2階', '1・2階'],
    ['1·2階', '1・2階'],
    ['1、2階', '1,2階'],
    // NFKC で数字になる文字
    ['①-②', '1-2'],
  ])('数字の間の同じ意味の記号をそろえる: %s → %s', (text, expected) => {
    expect(normalizeNoHitQuestion(text)).toBe(expected);
  });

  it('桁区切りのカンマは外し、3 桁でないカンマは残す', () => {
    expect(normalizeNoHitQuestion('1,000円')).toBe('1000円');
    expect(normalizeNoHitQuestion('1，000円')).toBe('1000円');
    expect(normalizeNoHitQuestion('1,000,000円')).toBe('1000000円');
    expect(normalizeNoHitQuestion('1000円')).toBe('1000円');
    expect(normalizeNoHitQuestion('1,00')).toBe('1,00');
    expect(normalizeNoHitQuestion('1,0000')).toBe('1,0000');
  });

  it('電話番号は、区切りの記号の有無で別の形になり、空白だけの区切りは消える（今の動きを固定する）', () => {
    expect(normalizeNoHitQuestion('03-1234-5678')).toBe('03-1234-5678');
    expect(normalizeNoHitQuestion('0312345678')).toBe('0312345678');
    expect(normalizeNoHitQuestion('03(1234)5678')).toBe('03(1234)5678');
    expect(normalizeNoHitQuestion('090 1234 5678')).toBe('09012345678');
  });

  it('記号だけの質問は空の文字列にせず、空白をそろえた形を返す', () => {
    expect(normalizeNoHitQuestion('？？？')).toBe('???');
    expect(normalizeNoHitQuestion('　？　 ！ ')).toBe('? !');
    // キーキャップの「#」は記号で、異体字セレクタとキーキャップの結合文字も消えるので、記号だけの質問になる
    expect(normalizeNoHitQuestion('#\uFE0F\u20E3')).toBe('#\uFE0F\u20E3');
  });

  it('絵文字は消さずに残し、決まり文句を外した後に絵文字だけが残る形も認める', () => {
    expect(normalizeNoHitQuestion('🚻')).toBe('🚻');
    expect(normalizeNoHitQuestion('🚻はどこ')).toBe('🚻');
    expect(normalizeNoHitQuestion('🚻どこ？')).toBe('🚻');
    expect(normalizeNoHitQuestion('🍴はどこ')).toBe('🍴');
  });

  it('同じ絵文字の表記の違い（異体字セレクタ・肌の色・結合用の見えない文字・タグ文字）はそろえる', () => {
    expect(normalizeNoHitQuestion('❤\uFE0F')).toBe('❤');
    expect(normalizeNoHitQuestion('☎\uFE0Fはどこ')).toBe('☎');
    expect(normalizeNoHitQuestion('👍\u{1F3FD}')).toBe('👍');
    expect(normalizeNoHitQuestion('👨\u200D👩\u200D👧')).toBe('👨👩👧');
    expect(normalizeNoHitQuestion('🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}')).toBe('🏴');
    expect(normalizeNoHitQuestion('1\uFE0F\u20E3')).toBe('1');
  });

  it('文末の飾りの絵文字があると決まり文句は外れず、絵文字の無い質問とはまとまらない', () => {
    expect(normalizeNoHitQuestion('トイレはどこ😊')).toBe('トイレはどこ😊');
    expect(normalizeNoHitQuestion('トイレはどこ')).toBe('トイレ');
  });

  it('結合した濁点だけが残る、見えないキーを作らない', () => {
    expect(normalizeNoHitQuestion('\u3099どこ')).toBe('\u3099どこ');
  });

  it('質問文が無い・空・空白だけのときは null', () => {
    expect(normalizeNoHitQuestion(undefined)).toBeNull();
    expect(normalizeNoHitQuestion('')).toBeNull();
    expect(normalizeNoHitQuestion(' \n\t　')).toBeNull();
  });

  it('500 文字の質問もそのまままとめた形にする', () => {
    const long = `${'あ'.repeat(497)}はどこ`;
    expect(normalizeNoHitQuestion(long)).toBe('あ'.repeat(497));
  });
});

describe('groupNoHitChats', () => {
  // 正常: まとまり方
  it('0 件なら空の配列', () => {
    expect(groupNoHitChats([])).toEqual([]);
  });

  it('1 件なら 1 つのまとまり', () => {
    const e = entry('トイレはどこですか？', 5, { fallbackSpotIdUsed: 'spot-info' });
    const groups = groupNoHitChats([e]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toEqual({
      key: expect.any(String),
      normalizedText: 'トイレ',
      areaId: 'area-a',
      count: 1,
      latestAt: e.timestamp,
      representative: 'トイレはどこですか？',
      fallbackPinCount: 1,
      kindCounts: { place: 0, info: 0, other: 0, unknown: 1 },
      entries: [e],
    });
  });

  it('書き方の違い（全角半角・？・はどこですか・ありますか）だけの質問を 1 つにまとめる', () => {
    const groups = groupNoHitChats([
      entry('トイレはどこですか？', 1),
      entry('ﾄｲﾚはどこ', 2),
      entry('トイレどこ', 3),
      entry('トイレ', 4),
      entry('トイレはありますか', 5),
    ]);
    expect(summary(groups)).toEqual([['トイレ', 'area-a', 5]]);
  });

  it('「多目的トイレ」と「トイレ」、「駐車場はいくらですか」と「駐車場はどこですか」はまとめない', () => {
    const groups = groupNoHitChats([
      entry('トイレはありますか', 1),
      entry('多目的トイレはありますか', 2),
      entry('駐車場はいくらですか', 3),
      entry('駐車場はどこですか', 4),
    ]);
    expect(groups.map((g) => g.normalizedText).sort()).toEqual(
      ['トイレ', '多目的トイレ', '駐車場', '駐車場はいくら'].sort(),
    );
  });

  it('同じ質問でもエリアが違えば分ける', () => {
    const groups = groupNoHitChats([
      entry('トイレはどこ', 1, { areaId: 'area-a' }),
      entry('トイレはどこ', 2, { areaId: 'area-b' }),
      entry('トイレ？', 3, { areaId: 'area-b' }),
    ]);
    expect(summary(groups)).toEqual([
      ['トイレ', 'area-b', 2],
      ['トイレ', 'area-a', 1],
    ]);
  });

  it('エリアが無い・空のものは 1 つの「不明」のエリアにまとめ、areaId は undefined', () => {
    const groups = groupNoHitChats([
      entry('トイレ', 1, { areaId: undefined }),
      entry('トイレ', 2, { areaId: '' }),
    ]);
    expect(summary(groups)).toEqual([['トイレ', undefined, 2]]);
  });

  it('質問文が無い・空・空白だけのものは 1 つのまとまりにし、まとめた形と代表の文は null', () => {
    const groups = groupNoHitChats([
      entry(undefined, 1),
      entry('', 2),
      entry('  ', 3),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].normalizedText).toBeNull();
    expect(groups[0].representative).toBeNull();
    expect(groups[0].count).toBe(3);
  });

  it('よくある書き方の違いはまとめ、数字の間の記号が違う質問は分ける', () => {
    const groups = groupNoHitChats([
      entry('トイレは？', 1),
      entry('トイレがありますか', 2),
      entry('トイレってどこ', 3),
      entry('トイレの場所を教えて', 4),
      entry('1-2階のトイレ', 5),
      entry('1ー2階のトイレ', 6),
      entry('12階のトイレ', 7),
      entry('1,000円の席', 8),
      entry('1000円の席', 9),
    ]);
    expect(summary(groups)).toEqual([
      ['トイレ', 'area-a', 4],
      ['1000円の席', 'area-a', 2],
      ['1-2階のトイレ', 'area-a', 2],
      ['12階のトイレ', 'area-a', 1],
    ]);
  });

  it('絵文字の違う質問は分け、同じ絵文字の書き方の違いはまとめる', () => {
    const groups = groupNoHitChats([
      entry('🚻はどこ', 1),
      entry('🚻', 2),
      entry('🚻どこ？', 3),
      entry('🍴はどこ', 4),
      entry('トイレはどこ😊', 5),
      entry('トイレはどこ', 6),
    ]);
    expect(summary(groups)).toEqual([
      ['🚻', 'area-a', 3],
      ['トイレ', 'area-a', 1],
      ['トイレはどこ😊', 'area-a', 1],
      ['🍴', 'area-a', 1],
    ]);
  });

  it('「どこ？」だけの質問は空のキーにならず、「どこ」としてまとまる', () => {
    const groups = groupNoHitChats([entry('どこ？', 1), entry('どこ', 2), entry(undefined, 3)]);
    expect(summary(groups)).toEqual([
      ['どこ', 'area-a', 2],
      [null, 'area-a', 1],
    ]);
  });

  // 境界: キーが偶然ぶつからない
  it('「不明」という id のエリアと、エリアの無いものを分ける', () => {
    const groups = groupNoHitChats([
      entry('トイレ', 1, { areaId: '不明' }),
      entry('トイレ', 2, { areaId: undefined }),
    ]);
    expect(summary(groups)).toEqual([
      ['トイレ', undefined, 1],
      ['トイレ', '不明', 1],
    ]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(2);
  });

  it('区切りの文字を含むエリアの id でもキーがぶつからない', () => {
    const groups = groupNoHitChats([
      entry('b', 1, { areaId: 'a|' }),
      entry('|b', 2, { areaId: 'a' }),
      entry('"b', 3, { areaId: 'a","' }),
    ]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(3);
  });

  it('質問文の無いものと「（質問文なし）」という質問、記号だけの質問を分ける', () => {
    const groups = groupNoHitChats([
      entry(undefined, 1),
      entry('（質問文なし）', 2),
      entry('？', 3),
    ]);
    expect(groups.map((g) => g.normalizedText)).toEqual(['?', '質問文なし', null]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(3);
  });

  it('同じまとまりのキーは、元の文が違っても同じ', () => {
    const [a] = groupNoHitChats([entry('トイレはどこ', 1)]);
    const [b] = groupNoHitChats([entry('ﾄｲﾚ？', 9)]);
    expect(a.key).toBe(b.key);
  });

  // 正常: 並び順
  it('回数の多い順 → 最新の時刻の新しい順 → まとめた形の文字の順 → エリアの順（不明は最後）に並べる', () => {
    const groups = groupNoHitChats([
      // 回数 3
      entry('トイレ', 1),
      entry('トイレ', 2),
      entry('トイレ', 3),
      // 回数 1・最新 50 分
      entry('授乳室', 50),
      // 回数 1・最新 10 分（文字の順: atm < 喫煙所）
      entry('喫煙所', 10),
      entry('ATM', 10),
      // 回数 1・最新 5 分・同じ文字（エリアの順: area-a < area-b < 不明）
      entry('売店', 5, { areaId: undefined }),
      entry('売店', 5, { areaId: 'area-b' }),
      entry('売店', 5, { areaId: 'area-a' }),
    ]);
    expect(summary(groups)).toEqual([
      ['トイレ', 'area-a', 3],
      ['授乳室', 'area-a', 1],
      ['atm', 'area-a', 1],
      ['喫煙所', 'area-a', 1],
      ['売店', 'area-a', 1],
      ['売店', 'area-b', 1],
      ['売店', undefined, 1],
    ]);
  });

  it('元の記録は新しい順で、同じ時刻なら insertId の順', () => {
    const a = entry('トイレ', 1, { insertId: 'b' });
    const b = entry('トイレ', 3, { insertId: 'z' });
    const c = entry('トイレ', 1, { insertId: 'a' });
    const [group] = groupNoHitChats([a, b, c]);
    expect(group.entries.map((e) => e.insertId)).toEqual(['z', 'a', 'b']);
    expect(group.latestAt).toBe(b.timestamp);
  });

  // 正常: 代表の文
  it('代表の文は最も多い元の文', () => {
    const [group] = groupNoHitChats([
      entry('トイレはどこ', 1),
      entry('トイレはどこ', 2),
      entry('トイレ？', 9),
    ]);
    expect(group.representative).toBe('トイレはどこ');
  });

  it('代表の文は、同数なら新しいほう', () => {
    const [group] = groupNoHitChats([
      entry('トイレはどこ', 1),
      entry('トイレ？', 7),
      entry('トイレはどこ', 5),
      entry('トイレ？', 2),
    ]);
    expect(group.representative).toBe('トイレ？');
  });

  it('代表の文は、同数で同じ時刻なら文字の順', () => {
    const forward = groupNoHitChats([entry('トイレ？', 3), entry('トイレ!', 3)]);
    const backward = groupNoHitChats([entry('トイレ!', 3), entry('トイレ？', 3)]);
    expect(forward[0].representative).toBe('トイレ!');
    expect(backward[0].representative).toBe('トイレ!');
  });

  // 正常: 印の回数
  it('案内所などのピンは、fallbackSpotIdUsed が空でない文字列のものだけを数える', () => {
    const [group] = groupNoHitChats([
      entry('トイレ', 1, { fallbackSpotIdUsed: 'spot-info' }),
      entry('トイレ', 2, { fallbackSpotIdUsed: 'spot-info' }),
      entry('トイレ', 3, { fallbackSpotIdUsed: null }),
      entry('トイレ', 4, { fallbackSpotIdUsed: '' }),
      entry('トイレ', 5),
    ]);
    expect(group.fallbackPinCount).toBe(2);
  });

  it('印はまとまりごとに数える', () => {
    const groups = groupNoHitChats([
      entry('トイレ', 1, { fallbackSpotIdUsed: 'spot-info' }),
      entry('売店', 2),
    ]);
    expect(groups.map((g) => [g.normalizedText, g.fallbackPinCount])).toEqual([
      ['売店', 0],
      ['トイレ', 1],
    ]);
  });

  // 境界: 時刻
  it('時刻が 1970 年（読めなかった値）のものは、いちばん古いものとして並ぶ', () => {
    const old = entry('トイレ', 0, { timestamp: new Date(0) });
    const groups = groupNoHitChats([old, entry('売店', 1)]);
    expect(groups.map((g) => g.normalizedText)).toEqual(['売店', 'トイレ']);
    expect(groups[1].latestAt).toBe(old.timestamp);
  });

  it('不正な時刻（Invalid Date）は 1970 年よりも古いものとして扱い、並べ替えを壊さない', () => {
    const invalid = entry('トイレ', 0, { timestamp: new Date(Number.NaN), insertId: 'x' });
    const epoch = entry('トイレ', 0, { timestamp: new Date(0), insertId: 'y' });
    const groups = groupNoHitChats([invalid, epoch, entry('売店', 0, { timestamp: new Date(Number.NaN) })]);
    expect(groups.map((g) => g.normalizedText)).toEqual(['トイレ', '売店']);
    expect(groups[0].entries.map((e) => e.insertId)).toEqual(['y', 'x']);
    expect(groups[0].latestAt).toBe(epoch.timestamp);
  });

  it('500 文字の質問もまとめ、代表の文は切り詰めない', () => {
    const long = `${'あ'.repeat(497)}はどこ`;
    const [group] = groupNoHitChats([entry(long, 1), entry(`${'あ'.repeat(497)}？`, 2)]);
    expect(group.count).toBe(2);
    expect(group.representative).toBe(`${'あ'.repeat(497)}？`);
  });

  // 境界: 入力の順に依存しない（同数・同時刻・1970 年の同点を含める）
  it('入力の順を変えても、結果は同じ', () => {
    const input = [
      entry('トイレはどこ', 3),
      entry('トイレ？', 3),
      entry('売店', 3, { areaId: 'area-b' }),
      entry('売店', 3, { areaId: undefined }),
      entry('売店', 3),
      entry('授乳室', 0, { timestamp: new Date(0) }),
      entry('ATM', 0, { timestamp: new Date(0) }),
      entry(undefined, 3),
      entry('？', 3),
      entry('トイレ', 3, { insertId: 'same-a' }),
      entry('喫煙所', 2, { fallbackSpotIdUsed: 'spot-info' }),
      entry('喫煙所', 2),
    ];
    const expected = groupNoHitChats(input);
    const reversed = groupNoHitChats(input.slice().reverse());
    const rotated = groupNoHitChats([...input.slice(5), ...input.slice(0, 5)]);
    const interleaved = groupNoHitChats([
      ...input.filter((_, i) => i % 2 === 1),
      ...input.filter((_, i) => i % 2 === 0),
    ]);
    expect(reversed).toEqual(expected);
    expect(rotated).toEqual(expected);
    expect(interleaved).toEqual(expected);
  });

  // 速さ: 件数にほぼ比例すること（2,000 件で極端に遅くならないこと）を、まとめた結果で確かめる
  it('2,000 件をまとめても、件数の合計が入力と一致する', () => {
    const many: ChatLogEntry[] = [];
    for (let i = 0; i < 2000; i++) {
      many.push(entry(`質問${i % 300}はどこ`, i % 600, { areaId: `area-${i % 3}` }));
    }
    const groups = groupNoHitChats(many);
    expect(groups.reduce((sum, g) => sum + g.count, 0)).toBe(2000);
    expect(groups).toHaveLength(300);
  });
});

describe('takeTopNoHitGroups', () => {
  // まとまりの数と回数を決めて並べた入力を作る（i 番目のまとまりは i+1 回より多い順）
  function makeGroups(n: number): NoHitGroup[] {
    const input: ChatLogEntry[] = [];
    for (let i = 0; i < n; i++) {
      const times = n - i;
      for (let k = 0; k < times; k++) input.push(entry(`質問${i}`, k));
    }
    return groupNoHitChats(input);
  }

  it('上限の既定値は 20', () => {
    expect(NO_HIT_GROUP_LIMIT).toBe(20);
  });

  it('0 個なら空で、残りも 0', () => {
    expect(takeTopNoHitGroups([])).toEqual({ groups: [], restGroupCount: 0, restCount: 0 });
  });

  it('ちょうど 20 個なら全部出し、残りは 0 個・0 回', () => {
    const groups = makeGroups(20);
    const page = takeTopNoHitGroups(groups);
    expect(page.groups).toEqual(groups);
    expect(page.restGroupCount).toBe(0);
    expect(page.restCount).toBe(0);
  });

  it('21 個以上なら上位 20 個で切り、残りのまとまりの数と回数の合計を返す', () => {
    // 23 個: 回数は 23, 22, …, 1。残りは 3 個（3 回・2 回・1 回）で合計 6 回
    const groups = makeGroups(23);
    const page = takeTopNoHitGroups(groups);
    expect(page.groups).toEqual(groups.slice(0, 20));
    expect(page.restGroupCount).toBe(3);
    expect(page.restCount).toBe(6);
  });

  it('上限を指定できる', () => {
    const page = takeTopNoHitGroups(makeGroups(4), 1);
    expect(page.groups).toHaveLength(1);
    expect(page.restGroupCount).toBe(3);
    expect(page.restCount).toBe(3 + 2 + 1);
  });
});

// 指定した種類の記録を、同じ質問文で回数ぶん作る。kind が undefined なら、種類の記録が無いもの。
function entriesOfKind(
  userMessage: string,
  kind: ChatLogEntry['questionKind'],
  times: number,
): ChatLogEntry[] {
  return Array.from({ length: times }, (_, i) =>
    entry(userMessage, i, kind === undefined ? {} : { questionKind: kind }),
  );
}

describe('groupNoHitChats（質問の種類の回数）', () => {
  it('種類ごとに数え、項目の無い記録は unknown と数える', () => {
    const [group] = groupNoHitChats([
      ...entriesOfKind('営業時間', 'place', 1),
      ...entriesOfKind('営業時間', 'info', 3),
      ...entriesOfKind('営業時間', 'other', 2),
      ...entriesOfKind('営業時間', 'unknown', 1),
      ...entriesOfKind('営業時間', undefined, 4),
    ]);
    expect(group.kindCounts).toEqual({ place: 1, info: 3, other: 2, unknown: 5 });
    expect(countNonPlaceQuestions(group)).toBe(5);
    expect(group.count).toBe(11);
  });

  it('種類が違っても、同じ質問は 1 つのまとまり', () => {
    const groups = groupNoHitChats([
      ...entriesOfKind('営業時間', 'place', 1),
      ...entriesOfKind('営業時間？', 'info', 1),
    ]);
    expect(summary(groups)).toEqual([['営業時間', 'area-a', 2]]);
  });

  it('回数はまとまりごとに数える', () => {
    const groups = groupNoHitChats([
      ...entriesOfKind('営業時間', 'info', 2),
      ...entriesOfKind('トイレ', 'place', 1),
    ]);
    expect(groups.map((g) => [g.normalizedText, g.kindCounts])).toEqual([
      ['営業時間', { place: 0, info: 2, other: 0, unknown: 0 }],
      ['トイレ', { place: 1, info: 0, other: 0, unknown: 0 }],
    ]);
  });
});

describe('splitNoHitGroups', () => {
  // 1 つのまとまりを、種類ごとの回数を指定して作り、閉じた枠へ移るかを返す。
  function movesOut(counts: {
    place?: number;
    info?: number;
    other?: number;
    unknown?: number;
  }): boolean {
    const groups = groupNoHitChats([
      ...entriesOfKind('営業時間', 'place', counts.place ?? 0),
      ...entriesOfKind('営業時間', 'info', counts.info ?? 0),
      ...entriesOfKind('営業時間', 'other', counts.other ?? 0),
      ...entriesOfKind('営業時間', 'unknown', counts.unknown ?? 0),
    ]);
    const { placeGroups, nonPlaceGroups } = splitNoHitGroups(groups);
    expect(placeGroups.length + nonPlaceGroups.length).toBe(1);
    return nonPlaceGroups.length === 1;
  }

  it('unknown を除いて、場所以外のほうが多ければ移す', () => {
    expect(movesOut({ info: 2, place: 1, unknown: 3 })).toBe(true);
    expect(movesOut({ info: 1 })).toBe(true);
    expect(movesOut({ other: 1 })).toBe(true);
    expect(movesOut({ info: 1, unknown: 9 })).toBe(true);
  });

  it('info と other は合計して比べる', () => {
    expect(movesOut({ info: 1, other: 1, place: 1 })).toBe(true);
    expect(movesOut({ info: 1, other: 1, place: 2 })).toBe(false);
  });

  it('場所のほうが多ければ本体に残す', () => {
    expect(movesOut({ place: 2, info: 1 })).toBe(false);
    expect(movesOut({ place: 1 })).toBe(false);
  });

  it('同数は本体に残す（すべて unknown の 0 対 0 を含む）', () => {
    expect(movesOut({ place: 1, info: 1 })).toBe(false);
    expect(movesOut({ place: 2, info: 1, other: 1, unknown: 5 })).toBe(false);
    expect(movesOut({ unknown: 3 })).toBe(false);
  });

  it('種類の記録が無いまとまりは本体に残す', () => {
    const { placeGroups, nonPlaceGroups } = splitNoHitGroups(
      groupNoHitChats(entriesOfKind('営業時間', undefined, 3)),
    );
    expect(placeGroups).toHaveLength(1);
    expect(nonPlaceGroups).toEqual([]);
  });

  it('0 個なら両方とも空', () => {
    expect(splitNoHitGroups([])).toEqual({ placeGroups: [], nonPlaceGroups: [] });
  });

  it('分けた後も、それぞれの並びは元のまま', () => {
    const { placeGroups, nonPlaceGroups } = splitNoHitGroups(
      groupNoHitChats([
        ...entriesOfKind('料金', 'info', 4),
        ...entriesOfKind('トイレ', 'place', 3),
        ...entriesOfKind('営業時間', 'info', 2),
        ...entriesOfKind('売店', 'place', 1),
      ]),
    );
    expect(placeGroups.map((g) => g.normalizedText)).toEqual(['トイレ', '売店']);
    expect(nonPlaceGroups.map((g) => g.normalizedText)).toEqual(['料金', '営業時間']);
  });

  // 上位で切ってから分けると、本体が上限より少なくなる。回数の多い順の先頭を場所以外にして確かめる。
  it('分けてから上位を取ると、場所以外が上位にあっても本体は上限まで出る', () => {
    const input: ChatLogEntry[] = [];
    for (let i = 0; i < 5; i++) input.push(...entriesOfKind(`料金${i}番`, 'info', 3));
    for (let i = 0; i < 21; i++) input.push(...entriesOfKind(`売店${i}番`, 'place', 1));
    const { placeGroups, nonPlaceGroups } = splitNoHitGroups(groupNoHitChats(input));
    const place = takeTopNoHitGroups(placeGroups);
    const nonPlace = takeTopNoHitGroups(nonPlaceGroups);
    expect([place.groups.length, place.restGroupCount, place.restCount]).toEqual([20, 1, 1]);
    expect([nonPlace.groups.length, nonPlace.restGroupCount, nonPlace.restCount]).toEqual([5, 0, 0]);
  });
});
