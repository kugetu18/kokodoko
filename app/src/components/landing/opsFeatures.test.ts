import { describe, expect, it } from 'vitest';
import { OPS_FEATURES, OPS_HEADING, OPS_LEAD, OPS_NOTE } from './opsFeatures';

// 帯に使ってよい色の class（製品の 4 色。tailwind.config.ts の brand-* の名前）
const ACCENTS = ['bg-brand-aqua', 'bg-brand-orange', 'bg-brand-pink', 'bg-brand-green'];

// 管理画面でできることより大きく読める言い方。
// 費用は目安でしかなく、知らせる仕組みは無く、上限は管理画面からは変えられず、一覧は直近の一部だけのため
const OVERSTATEMENTS = ['請求額がわかる', '費用がわかる', '知らせ', '通知', '設定できる', 'すべて', '答えられなかった'];

describe('上限の書き方', () => {
  // 上限の値は導入するときに決めるもので、管理画面には変える操作が無い。
  // 上限の文に「管理画面から」を付けると、画面から変えられると読めてしまう
  it('上限を書いた文に「管理画面から」を付けない', () => {
    const limitSentences = OPS_FEATURES.flatMap((f) => f.body.split('。')).filter((s) => s.includes('上限'));
    expect(limitSentences.length).toBeGreaterThan(0);
    for (const sentence of limitSentences) {
      expect(sentence).not.toContain('管理画面');
    }
  });
});

describe('運営する人向けの節の文', () => {
  // 2 列 × 2 段で並べるので 4 枚。見出しが重なると React の key も重なる
  it('カードは 4 枚で、見出しが重ならない', () => {
    expect(OPS_FEATURES).toHaveLength(4);
    expect(new Set(OPS_FEATURES.map((f) => f.title)).size).toBe(OPS_FEATURES.length);
  });

  // 帯の色は製品の色の名前だけ（値を直接書くと、色の決まりから外れる）
  it('帯の色は製品の 4 色のどれか', () => {
    for (const feature of OPS_FEATURES) {
      expect(ACCENTS).toContain(feature.accent);
    }
  });

  // 題・説明・見出し・本文・注記のどれも空でない
  it('文が空でない', () => {
    const texts = [OPS_HEADING, OPS_LEAD, OPS_NOTE, ...OPS_FEATURES.flatMap((f) => [f.title, f.body])];
    for (const text of texts) {
      expect(text.trim()).not.toBe('');
    }
  });

  // 場所が出なかった質問は、似た書き方をまとめて多い順に見られる（最近の一覧、とは書かない）
  it('場所が出なかった質問のカードは、似た書き方をまとめて多い順に見られると書く', () => {
    const noHit = OPS_FEATURES.find((f) => f.title.includes('場所が出なかった'));
    expect(noHit?.body).toContain('似た書き方ごとにまとめ');
    expect(noHit?.body).toContain('多い順');
  });

  // 費用は単価と為替から計算した目安なので、カードにも注記にも「目安」を書き、請求額ではないと断る
  it('費用は目安と書き、請求額ではないと断る', () => {
    const cost = OPS_FEATURES.find((f) => f.title.includes('費用'));
    expect(cost?.title).toContain('目安');
    expect(cost?.body).toContain('目安');
    expect(OPS_NOTE).toContain('目安');
    expect(OPS_NOTE).toContain('請求額ではありません');
  });

  // 言い過ぎの言い方が、どの文にも無い
  it.each(OVERSTATEMENTS)('「%s」と書かない', (phrase) => {
    const texts = [OPS_HEADING, OPS_LEAD, OPS_NOTE, ...OPS_FEATURES.flatMap((f) => [f.title, f.body])];
    for (const text of texts) {
      expect(text).not.toContain(phrase);
    }
  });
});
