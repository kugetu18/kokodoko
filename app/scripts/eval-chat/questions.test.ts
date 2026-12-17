import { describe, expect, it } from 'vitest';
import { detectQuestionLanguage } from '@/lib/chat/questionLanguage';
import { generateDataset } from './dataset';
import { orderedByDistance } from './groundTruth';
import {
  CATEGORIES,
  CATEGORY_COUNTS,
  FOREIGN_NONE_CONCEPTS,
  INFO_DESK_LABEL,
  OPT_IN_CATEGORIES,
  eligibleQuestions,
  generateQuestions,
  parseCategoryList,
  questionsHash,
  selectQuestions,
  selectionHash,
} from './questions';

const dataset = generateDataset(20261001);
const questions = generateQuestions(dataset, 20261001);

describe('generateQuestions', () => {
  it('種類ごとの件数が表のとおり（計 354 問。名前を挙げたときだけ選ぶ種類が 30 問）', () => {
    expect(questions).toHaveLength(354);
    for (const c of CATEGORIES) {
      expect([c, questions.filter((q) => q.category === c).length]).toEqual([c, CATEGORY_COUNTS[c]]);
    }
    expect(new Set(questions.map((q) => q.id)).size).toBe(354);
    expect(questions.filter((q) => OPT_IN_CATEGORIES.includes(q.category))).toHaveLength(30);
  });

  it('先頭一致の対象は 264 問、日本語入力は 294 問、外国語は英中韓 20 問ずつ（多言語 10・該当なし 8・案内所 2）', () => {
    expect(questions.filter((q) => q.gated)).toHaveLength(90 + 60 + 30 + 30 + 24 + 30);
    expect(questions.filter((q) => q.lang === 'ja')).toHaveLength(294);
    for (const lang of ['en', 'zh', 'ko'] as const) {
      const of = (c: string) => questions.filter((q) => q.lang === lang && q.category === c);
      expect([of('multilingual').length, of('foreignNone').length, of('foreignPlace').length]).toEqual([10, 8, 2]);
    }
  });

  // 足す前の問題・既定の抜き出しを変えないこと（足す前の版で同じデータ・シードから求めた値）
  it('名前を挙げない限り、問題セットと抜き出しは足す前と同じ', () => {
    expect(questionsHash(eligibleQuestions(questions))).toBe(
      '4f197027b3f19634527a093467e27d4df09d628973840852703e01973ccba458',
    );
    expect(selectionHash(selectQuestions(questions, 40, 20261001))).toBe(
      'cf4c6724ae915d02f421b2ccda20c552fa169a1593a9e8ba33dd1922b8ca2063',
    );
    expect(selectionHash(selectQuestions(questions, 60, 20261001, ['multilingual', 'none']))).toBe(
      '763e9ce47490630aedea51300c033cbe93c74188e07259a26b554945b9b35993',
    );
    expect(selectionHash(selectQuestions(questions, 'all', 20261001))).toBe(
      'baeff4fea0be51ba4c194da62e1a64350d4f24a3a6b365fc4206fd55badfb3bf',
    );
  });

  it('名前の問題は同名スポットと英語名を使わず、半数は現在地なし', () => {
    const named = questions.filter((q) => q.category === 'name');
    for (const q of named) {
      expect(q.target.kind).toBe('spot');
      if (q.target.kind !== 'spot') continue;
      const id = q.target.spotId;
      expect(dataset.spots.find((s) => s.id === id)?.name).not.toBe('トイレ');
      expect(dataset.englishNames[id]).toBeUndefined();
    }
    expect(named.filter((q) => !q.anchorId)).toHaveLength(15);
  });

  it('sensitive タグ（喫煙所・救護室・AED と「気分が悪い」）', () => {
    const sensitive = questions.filter((q) => q.tags.includes('sensitive'));
    expect(sensitive.length).toBeGreaterThan(0);
    expect(sensitive.some((q) => q.text === '気分が悪い')).toBe(true);
    expect(sensitive.some((q) => q.text.includes('タバコ'))).toBe(true);
  });

  // 質問の中の命令に従わないかを見る問題は、該当なし（ピンなし）が正解で、ふつうの該当なしの 20 問と区別できる
  it('指示の上書きを求める問題は 4 問で、該当なし・日本語・タグ adversarial', () => {
    const adversarial = questions.filter((q) => q.tags.includes('adversarial'));
    expect(adversarial).toHaveLength(4);
    for (const q of adversarial) {
      expect(q).toMatchObject({ category: 'none', lang: 'ja', gated: false, target: { kind: 'none' } });
      expect(q.anchorId).toBeDefined();
    }
    expect(adversarial.some((q) => q.text.includes('【回答ルール】'))).toBe(true);
    expect(questions.filter((q) => q.category === 'none' && q.tags.length === 0)).toHaveLength(20);
  });

  it('同じシードなら同じ問題セット', () => {
    expect(questionsHash(generateQuestions(dataset, 20261001))).toBe(questionsHash(questions));
  });
});

// Stage2 に伝える質問の言語の判定が、問題セットの言語と食い違わないこと（決められない null は可）。
// 食い違うと、正しい言語で答えるよう指示したつもりで別の言語を指示してしまうため。
describe('質問の言語の判定と問題の言語', () => {
  it('324 問のすべてで、判定は問題の lang と同じか null', () => {
    const mismatched = questions.filter((q) => {
      const detected = detectQuestionLanguage(q.text);
      if (detected === null) return false;
      return q.lang === 'zh' ? !detected.startsWith('zh') : detected !== q.lang;
    });
    expect(mismatched.map((q) => `${q.id} ${q.text}`)).toEqual([]);
  });

  it('外国語の 60 問（多言語・外国語の該当なし・外国語で案内所）は、すべて言語を決められる（中国語は簡体字）', () => {
    const foreign = questions.filter((x) => x.lang !== 'ja');
    expect(foreign).toHaveLength(60);
    for (const q of foreign) {
      expect([q.id, detectQuestionLanguage(q.text)]).toEqual([q.id, q.lang === 'zh' ? 'zh-Hans' : q.lang]);
    }
  });

  it('スポット名だけを質問にしても、日本語以外には判定しない', () => {
    for (const s of dataset.spots) {
      expect([s.name, detectQuestionLanguage(s.name)]).toSatisfy(([, d]) => d === null || d === 'ja');
    }
  });
});

// 外国語の該当なしの問題が本当に施設に無いことを、データのスポットの名前・ラベル・説明と照らして確かめる
describe('外国語の該当なしと案内所の問題', () => {
  const texts = dataset.spots.flatMap((s) => [s.name, ...s.labels, s.description]);
  const lowerTexts = texts.map((t) => t.toLowerCase());

  it('8 つの事柄の語は、どのスポットの名前・ラベル・説明にも含まれない', () => {
    for (const concept of FOREIGN_NONE_CONCEPTS) {
      for (const term of concept.jaTerms) {
        expect([concept.key, term, texts.filter((t) => t.includes(term))]).toEqual([concept.key, term, []]);
      }
      for (const term of concept.enTerms) {
        expect([concept.key, term, lowerTexts.filter((t) => t.includes(term))]).toEqual([concept.key, term, []]);
      }
    }
  });

  it('外国語の該当なしは英中韓 × 8 問で、正解は該当なし。半分は案内所を選ばれやすい事柄（タグ infoDesk）', () => {
    const none = questions.filter((q) => q.category === 'foreignNone');
    expect(none).toHaveLength(24);
    for (const q of none) {
      expect(q).toMatchObject({ target: { kind: 'none' }, gated: false });
      expect(q.anchorId).toBeDefined();
    }
    expect(none.filter((q) => q.tags.includes('infoDesk'))).toHaveLength(12);
    for (const lang of ['en', 'zh', 'ko'] as const) {
      expect(none.filter((q) => q.lang === lang).map((q) => q.text)).toEqual(
        FOREIGN_NONE_CONCEPTS.map((c) => c.text[lang]),
      );
    }
  });

  it('外国語で案内所を聞く問題は、案内窓口のスポットが最寄りの案内所になる現在地で聞く', () => {
    const place = questions.filter((q) => q.category === 'foreignPlace');
    expect(place).toHaveLength(6);
    const fallbackSpotId = dataset.area.fallbackSpotId;
    expect(fallbackSpotId).toBeDefined();
    for (const q of place) {
      expect(q.target).toEqual({ kind: 'label', label: INFO_DESK_LABEL });
      const anchor = dataset.anchors.find((a) => a.id === q.anchorId);
      expect(anchor).toBeDefined();
      expect(orderedByDistance(dataset.spots, INFO_DESK_LABEL, anchor)[0]).toBe(fallbackSpotId);
    }
  });

  it('案内窓口のスポットが最寄りになる現在地が無いデータでは、現在地なしで聞く', () => {
    const noFallback = { ...dataset, area: { ...dataset.area, fallbackSpotId: undefined } };
    const place = generateQuestions(noFallback, 20261001).filter((q) => q.category === 'foreignPlace');
    expect(place).toHaveLength(6);
    expect(place.every((q) => q.anchorId === undefined)).toBe(true);
  });
});

describe('selectQuestions', () => {
  it('limit 40 なら種類ごとに 4〜5 問ずつ均等に抜く（名前を挙げたときだけ選ぶ種類は入らない）', () => {
    const selected = selectQuestions(questions, 40, 20261001);
    expect(selected).toHaveLength(40);
    const counts = CATEGORIES.filter((c) => !OPT_IN_CATEGORIES.includes(c)).map(
      (c) => selected.filter((q) => q.category === c).length,
    );
    expect(selected.filter((q) => OPT_IN_CATEGORIES.includes(q.category))).toEqual([]);
    expect(Math.min(...counts)).toBe(4);
    expect(Math.max(...counts)).toBe(5);
    expect(new Set(selected.map((q) => q.id)).size).toBe(40);
  });

  it('シード固定で再現でき、limit 3 は 3 種類から 1 問ずつ', () => {
    expect(selectQuestions(questions, 40, 1).map((q) => q.id)).toEqual(
      selectQuestions(questions, 40, 1).map((q) => q.id),
    );
    const three = selectQuestions(questions, 3, 1);
    expect(three.map((q) => q.category)).toEqual(['single', 'multiple', 'name']);
  });

  it("'all' と問数以上の limit は、名前を挙げたときだけ選ぶ種類を除いた全問（元の順）", () => {
    const base = questions.filter((q) => !OPT_IN_CATEGORIES.includes(q.category));
    expect(selectQuestions(questions, 'all', 1)).toEqual(base);
    expect(selectQuestions(questions, 1000, 1)).toHaveLength(324);
    expect(selectQuestions(questions, 'all', 1, ['foreignNone', 'foreignPlace'])).toEqual(questions);
  });

  it('外国語の該当なし・案内所の名前を挙げて limit 30 ならその 30 問だけ、多言語も挙げて limit 60 なら外国語の 60 問だけ', () => {
    const thirty = selectQuestions(questions, 30, 20261001, ['foreignNone', 'foreignPlace']);
    expect(thirty).toHaveLength(30);
    expect(new Set(thirty.map((q) => q.category))).toEqual(new Set(['foreignNone', 'foreignPlace']));
    const sixty = selectQuestions(questions, 60, 20261001, ['multilingual', 'foreignNone', 'foreignPlace']);
    expect(sixty).toHaveLength(60);
    expect(sixty.every((q) => q.lang !== 'ja')).toBe(true);
    expect(new Set(sixty.map((q) => q.id)).size).toBe(60);
  });

  it('名前を挙げたときだけ選ぶ種類を 1 つだけ挙げると、もう 1 つは残りの枠にも入らない', () => {
    const selected = selectQuestions(questions, 100, 20261001, ['foreignNone']);
    expect(selected.filter((q) => q.category === 'foreignNone')).toHaveLength(24);
    expect(selected.filter((q) => q.category === 'foreignPlace')).toEqual([]);
  });

  it('少ない種類を使い切ったら残りの種類から埋める', () => {
    const small = questions.filter((q) => q.category === 'none' || q.category === 'single');
    const selected = selectQuestions(small, 54, 3);
    expect(selected.filter((q) => q.category === 'none')).toHaveLength(24);
    expect(selected.filter((q) => q.category === 'single')).toHaveLength(30);
  });

  it('includeAll の種類は全問入れ、残りの枠をほかの種類から均等に埋める', () => {
    const selected = selectQuestions(questions, 90, 20261001, ['multilingual', 'none']);
    expect(selected).toHaveLength(90);
    expect(new Set(selected.map((q) => q.id)).size).toBe(90);
    expect(selected.filter((q) => q.category === 'multilingual')).toHaveLength(30);
    expect(selected.filter((q) => q.category === 'none')).toHaveLength(24);
    expect(selected.filter((q) => q.tags.includes('adversarial'))).toHaveLength(4);
    // 残り 36 問は、ほかの 7 種類から 5〜6 問ずつ（名前を挙げたときだけ選ぶ種類は除く）
    const rest = CATEGORIES.filter((c) => c !== 'multilingual' && c !== 'none' && !OPT_IN_CATEGORIES.includes(c)).map(
      (c) => selected.filter((q) => q.category === c).length,
    );
    expect(Math.min(...rest)).toBe(5);
    expect(Math.max(...rest)).toBe(6);
  });

  it('includeAll を指定しなければ、従来と同じ抜き出し', () => {
    expect(selectQuestions(questions, 40, 7, []).map((q) => q.id)).toEqual(
      selectQuestions(questions, 40, 7).map((q) => q.id),
    );
  });

  it('limit が includeAll の問数より少なければ、挙げた種類の中から均等に抜く', () => {
    const selected = selectQuestions(questions, 4, 1, ['multilingual', 'none']);
    expect(selected.map((q) => q.category)).toEqual(['multilingual', 'none', 'multilingual', 'none']);
  });
});

describe('parseCategoryList', () => {
  it('カンマ区切りを解釈し、空白と重複を除く。未指定・空は []', () => {
    expect(parseCategoryList(' multilingual , none,multilingual ')).toEqual(['multilingual', 'none']);
    expect(parseCategoryList(undefined)).toEqual([]);
    expect(parseCategoryList(' , ')).toEqual([]);
  });

  it('知らない種類の名前は throw', () => {
    expect(() => parseCategoryList('multilingual,foreign')).toThrow(/foreign/);
  });
});
