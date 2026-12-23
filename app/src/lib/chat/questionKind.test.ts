import { describe, expect, it } from 'vitest';
import { QUESTION_KINDS, normalizeQuestionKind } from './questionKind';

// 値の一覧は複数の読み取り側が共有するため、増減や並び替えに気づけるようにする
describe('QUESTION_KINDS', () => {
  it('値の一覧と並び順を固定する', () => {
    expect(QUESTION_KINDS).toEqual(['place', 'info', 'other', 'unknown']);
  });
});

// 決まった 3 つの文字だけを通し、それ以外は型を問わず unknown にすること
describe('normalizeQuestionKind', () => {
  it('place / info / other はそのまま返す', () => {
    // 一致した値は変えずに返る
    expect(normalizeQuestionKind('place')).toBe('place');
    expect(normalizeQuestionKind('info')).toBe('info');
    expect(normalizeQuestionKind('other')).toBe('other');
  });

  it("'unknown' という文字は unknown", () => {
    // 通す対象の 3 つに含まれないが、結果は同じ文字になる
    expect(normalizeQuestionKind('unknown')).toBe('unknown');
  });

  it('知らない文字と空文字は unknown', () => {
    // 似た綴りや、オブジェクトが元から持つ名前も通さない
    for (const v of ['places', 'location', '場所', 'toString', '']) {
      expect([v, normalizeQuestionKind(v)]).toEqual([v, 'unknown']);
    }
  });

  it('大文字を含む文字は小文字化せず unknown', () => {
    // 失敗したときに入力が分かるよう、入力と結果の組で比べる
    for (const v of ['Place', 'PLACE', 'Info', 'OTHER']) {
      expect([v, normalizeQuestionKind(v)]).toEqual([v, 'unknown']);
    }
  });

  it('前後に空白がある文字は取り除かず unknown', () => {
    // 半角・全角の空白、タブ、改行のどれが付いても一致とみなさない
    for (const v of [' place', 'place ', ' info ', 'other\n', '\tplace', '　place']) {
      expect([v, normalizeQuestionKind(v)]).toEqual([v, 'unknown']);
    }
  });

  it('数・真偽値・null・undefined は unknown', () => {
    // 文字列でない値は、真偽の扱いに関係なくそろえる
    for (const v of [0, 1, Number.NaN, true, false, null, undefined]) {
      expect([v, normalizeQuestionKind(v)]).toEqual([v, 'unknown']);
    }
  });

  it('配列とオブジェクトは、中に決まった値があっても unknown', () => {
    // 文字列に変換すると 'place' になる値（配列・String オブジェクト）も通さない
    for (const v of [[], ['place'], {}, { questionKind: 'place' }, new String('place')]) {
      expect([v, normalizeQuestionKind(v)]).toEqual([v, 'unknown']);
    }
  });
});
