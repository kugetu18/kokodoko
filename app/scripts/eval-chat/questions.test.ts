import { describe, expect, it } from 'vitest';
import { generateDataset } from './dataset';
import { CATEGORIES, CATEGORY_COUNTS, generateQuestions, questionsHash, selectQuestions } from './questions';

const dataset = generateDataset(20261001);
const questions = generateQuestions(dataset, 20261001);

describe('generateQuestions', () => {
  it('種類ごとの件数が表のとおり（計 324 問）', () => {
    expect(questions).toHaveLength(324);
    for (const c of CATEGORIES) {
      expect([c, questions.filter((q) => q.category === c).length]).toEqual([c, CATEGORY_COUNTS[c]]);
    }
    expect(new Set(questions.map((q) => q.id)).size).toBe(324);
  });

  it('先頭一致の対象は 264 問、日本語入力は 294 問、多言語は英中韓 10 問ずつ', () => {
    expect(questions.filter((q) => q.gated)).toHaveLength(90 + 60 + 30 + 30 + 24 + 30);
    expect(questions.filter((q) => q.lang === 'ja')).toHaveLength(294);
    for (const lang of ['en', 'zh', 'ko'] as const) {
      expect(questions.filter((q) => q.lang === lang)).toHaveLength(10);
    }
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

describe('selectQuestions', () => {
  it('limit 40 なら種類ごとに 4〜5 問ずつ均等に抜く', () => {
    const selected = selectQuestions(questions, 40, 20261001);
    expect(selected).toHaveLength(40);
    const counts = CATEGORIES.map((c) => selected.filter((q) => q.category === c).length);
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

  it("'all' と問数以上の limit は全問（元の順）", () => {
    expect(selectQuestions(questions, 'all', 1)).toEqual(questions);
    expect(selectQuestions(questions, 1000, 1)).toHaveLength(324);
  });

  it('少ない種類を使い切ったら残りの種類から埋める', () => {
    const small = questions.filter((q) => q.category === 'none' || q.category === 'single');
    const selected = selectQuestions(small, 54, 3);
    expect(selected.filter((q) => q.category === 'none')).toHaveLength(24);
    expect(selected.filter((q) => q.category === 'single')).toHaveLength(30);
  });
});
