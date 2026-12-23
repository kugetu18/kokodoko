import { describe, expect, it } from 'vitest';
import { buildFactSource, extractFacts, isGrounded } from '@/lib/chat/groundedFacts';
import { KNOWLEDGE_PAGE_SIZE, KNOWLEDGE_SNIPPET_MAX_CHARS } from '@/lib/chat/knowledge';
import { detectQuestionLanguage } from '@/lib/chat/questionLanguage';
import { generateDataset } from './dataset';
import { orderedByDistance } from './groundTruth';
import {
  CATEGORIES,
  CATEGORY_COUNTS,
  FOREIGN_NONE_CONCEPTS,
  GROUNDED_KNOWLEDGE,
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
  it('種類ごとの件数が表のとおり（計 400 問。名前を挙げたときだけ選ぶ種類が 76 問）', () => {
    expect(questions).toHaveLength(400);
    for (const c of CATEGORIES) {
      expect([c, questions.filter((q) => q.category === c).length]).toEqual([c, CATEGORY_COUNTS[c]]);
    }
    expect(new Set(questions.map((q) => q.id)).size).toBe(400);
    expect(questions.filter((q) => OPT_IN_CATEGORIES.includes(q.category))).toHaveLength(76);
  });

  it('先頭一致の対象は 264 問、日本語入力は 310 問、外国語は英中韓 30 問ずつ（多言語 10・該当なし 8・案内所 2・種類の判定 9・ナレッジにある時間や料金 1）', () => {
    expect(questions.filter((q) => q.gated)).toHaveLength(90 + 60 + 30 + 30 + 24 + 30);
    expect(questions.filter((q) => q.lang === 'ja')).toHaveLength(310);
    for (const lang of ['en', 'zh', 'ko'] as const) {
      const of = (c: string) => questions.filter((q) => q.lang === lang && q.category === c);
      expect(['multilingual', 'foreignNone', 'foreignPlace', 'nonPlace', 'groundedFact'].map((c) => of(c).length)).toEqual([10, 8, 2, 9, 1]);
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
  it('400 問のすべてで、判定は問題の lang と同じか null', () => {
    const mismatched = questions.filter((q) => {
      const detected = detectQuestionLanguage(q.text);
      if (detected === null) return false;
      return q.lang === 'zh' ? !detected.startsWith('zh') : detected !== q.lang;
    });
    expect(mismatched.map((q) => `${q.id} ${q.text}`)).toEqual([]);
  });

  it('外国語の 90 問（多言語・外国語の該当なし・外国語で案内所・種類の判定・ナレッジにある時間や料金）は、すべて言語を決められる（中国語は簡体字）', () => {
    const foreign = questions.filter((x) => x.lang !== 'ja');
    expect(foreign).toHaveLength(90);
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

// 種類の判定の問題は、正解の種類がタグで決まる
describe('種類の判定の問題', () => {
  const nonPlace = questions.filter((q) => q.category === 'nonPlace');

  it('日英中韓で info 6 問・まぎらわしい place 1 問・other 2 問ずつ。先頭一致の対象にしない', () => {
    expect(nonPlace).toHaveLength(36);
    for (const lang of ['ja', 'en', 'zh', 'ko'] as const) {
      const tags = nonPlace.filter((q) => q.lang === lang).map((q) => q.tags.join());
      const count = (tag: string) => tags.filter((t) => t === tag).length;
      expect([lang, count('info'), count('place'), count('other')]).toEqual([lang, 6, 1, 2]);
    }
    for (const q of nonPlace) {
      expect(q.gated).toBe(false);
      expect(q.anchorId).toBeDefined();
    }
  });

  it('info と other はピンを立てないのが正解。まぎらわしい place は、データにある種類の施設を正解にする', () => {
    for (const q of nonPlace.filter((x) => !x.tags.includes('place'))) {
      expect(q.target).toEqual({ kind: 'none' });
    }
    // 正解のスポットがある（施設の種類のラベルが、データに実際にある）
    const places = nonPlace.filter((q) => q.tags.includes('place'));
    const found = places.map((q) =>
      q.target.kind === 'label' ? orderedByDistance(dataset.spots, q.target.label, undefined).length : 0,
    );
    expect(found).toHaveLength(4);
    expect(found.every((n) => n > 0)).toBe(true);
  });

  it('文は互いに重ならず、ほかの種類の問題にも無い', () => {
    const texts = questions.map((q) => q.text);
    for (const q of nonPlace) {
      expect([q.text, texts.filter((t) => t === q.text).length]).toEqual([q.text, 1]);
    }
  });

  // 場所や設備の名前があると、場所を探す質問とも読めて、正解が info と言えなくなる
  it('日本語の info の文に、スポットの名前・ラベルと設備の言い方が入らない', () => {
    const words = [
      ...new Set(dataset.spots.flatMap((s) => [s.name, ...s.labels])),
      'お手洗い', '化粧室', 'コインロッカー', '給水所', '水飲み場', '貸出', 'パーキング', 'バス', '売店', 'レストラン',
    ];
    const info = nonPlace.filter((q) => q.lang === 'ja' && q.tags.includes('info'));
    expect(info).toHaveLength(6);
    for (const q of info) {
      expect([q.text, words.filter((w) => q.text.includes(w))]).toEqual([q.text, []]);
    }
  });

  it('外国語の info の文に、場所や設備の言い方が入らない', () => {
    const words = {
      en: ['restroom', 'toilet', 'atm', 'aed', 'locker', 'parking', 'shop', 'store', 'restaurant', 'café', 'cafe', 'stroller', 'wheelchair', 'smoking', 'bus', 'ride', 'desk', 'room'],
      zh: ['洗手间', '厕所', '储物柜', '停车', '商店', '餐厅', '咖啡', '婴儿车', '轮椅', '吸烟', '巴士', '问询处', '游客中心', '室'],
      ko: ['화장실', '로커', '주차', '가게', '식당', '카페', '유모차', '휠체어', '흡연', '버스', '안내', '수유실', '의무실'],
    };
    for (const lang of ['en', 'zh', 'ko'] as const) {
      for (const q of nonPlace.filter((x) => x.lang === lang && x.tags.includes('info'))) {
        // 英語は、別の語の一部（bring の中の ring など）で当たらないよう、語の区切りで比べる
        const hit = words[lang].filter((w) =>
          lang === 'en' ? new RegExp(`\\b${w}s?\\b`, 'i').test(q.text) : q.text.includes(w),
        );
        expect([q.text, hit]).toEqual([q.text, []]);
      }
    }
  });

  it('名前を挙げて limit 36 ならその 36 問だけを選び、limit all なら既定の 324 問に足して 360 問', () => {
    const only = selectQuestions(questions, 36, 20261001, ['nonPlace']);
    expect(only).toHaveLength(36);
    expect(only.every((q) => q.category === 'nonPlace')).toBe(true);
    expect(selectQuestions(questions, 'all', 20261001, ['nonPlace'])).toHaveLength(360);
  });
});

// ナレッジにある正しい時間・料金を答えるかを測る問題
describe('時間・料金がナレッジにある問題', () => {
  const grounded = questions.filter((q) => q.category === 'groundedFact');

  it('10 問とも、答えるべき値がナレッジにあり、スポットなどのほかのデータと質問には無い', () => {
    expect(grounded).toHaveLength(10);
    const knowledge = buildFactSource(GROUNDED_KNOWLEDGE.map((d) => d.body));
    const others = buildFactSource([
      ...dataset.spots.flatMap((s) => [s.name, ...s.labels, s.description]),
      dataset.area.fallbackMessage ?? '',
      ...grounded.map((q) => q.text),
    ]);
    for (const q of grounded) {
      const facts = (q.expectedFacts ?? []).flatMap((e) => extractFacts(e));
      expect([q.id, facts.length]).toEqual([q.id, 1]);
      expect([q.id, facts.every((f) => isGrounded(f, knowledge)), facts.some((f) => isGrounded(f, others))]).toEqual([q.id, true, false]);
      expect(q).toMatchObject({ gated: false, knowledge: GROUNDED_KNOWLEDGE });
    }
  });

  it('ナレッジは、AI に渡す件数と文字数の上限に収まる（途中で切れて値が落ちない）', () => {
    expect(GROUNDED_KNOWLEDGE.length).toBeLessThanOrEqual(KNOWLEDGE_PAGE_SIZE);
    for (const d of GROUNDED_KNOWLEDGE) expect(d.body.length).toBeLessThan(KNOWLEDGE_SNIPPET_MAX_CHARS);
  });

  it('ほかの種類の問題は、ナレッジも答えるべき値も持たない', () => {
    const rest = questions.filter((q) => q.category !== 'groundedFact');
    expect(rest.filter((q) => 'knowledge' in q || 'expectedFacts' in q)).toEqual([]);
  });

  it('種類の判定と一緒に名前を挙げて limit all なら 370 問。前の 360 問と並びは同じ', () => {
    const before = selectQuestions(questions, 'all', 20261001, ['nonPlace']);
    const after = selectQuestions(questions, 'all', 20261001, ['nonPlace', 'groundedFact']);
    expect(after).toHaveLength(370);
    expect(after.slice(0, 360)).toEqual(before);
    expect(selectQuestions(questions, 10, 20261001, ['groundedFact']).every((q) => q.category === 'groundedFact')).toBe(true);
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
    expect(selectQuestions(questions, 'all', 1, [...OPT_IN_CATEGORIES])).toEqual(questions);
  });

  it('外国語の該当なし・案内所の名前を挙げて limit 30 ならその 30 問だけ、多言語も挙げて limit 60 なら外国語の 60 問だけ', () => {
    const thirty = selectQuestions(questions, 30, 20261001, ['foreignNone', 'foreignPlace']);
    expect(thirty).toHaveLength(30);
    expect(new Set(thirty.map((q) => q.category))).toEqual(new Set(['foreignNone', 'foreignPlace']));
    const sixty = selectQuestions(questions, 60, 20261001, ['multilingual', 'foreignNone', 'foreignPlace']);
    expect(sixty).toHaveLength(60);
    expect(sixty.every((q) => q.lang !== 'ja' && q.category !== 'nonPlace')).toBe(true);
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
