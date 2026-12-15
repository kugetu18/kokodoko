import { describe, expect, it } from 'vitest';
import { assertValidBlobKey } from '@/lib/blob/types';
import { buildTextPath } from '@/lib/knowledge/paths';
import {
  AREA_DOME,
  AREA_IDS,
  AREA_MAIN,
  CATEGORIES,
  DOCS,
  GLOBAL_AREA_ID,
  QUESTIONS,
  renderDocText,
} from './dataset';

const docById = new Map(DOCS.map((d) => [d.docId, d]));

// vitest/valid-expect が expect の第 2 引数（メッセージ）を許さないので、問題を集めて空であることを確かめる
describe('DOCS', () => {
  it('25〜40 件で、docId は重複せず、BlobStore のキーとして有効', () => {
    expect(DOCS.length).toBeGreaterThanOrEqual(25);
    expect(DOCS.length).toBeLessThanOrEqual(40);
    expect(docById.size).toBe(DOCS.length);
    const problems: string[] = [];
    for (const d of DOCS) {
      if (!/^[a-z0-9-]+$/.test(d.docId)) problems.push(`${d.docId}: docId の形式`);
      try {
        assertValidBlobKey(buildTextPath(d.areaId, d.docId));
      } catch {
        problems.push(`${d.docId}: BlobStore のキーとして無効`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('本文は 150〜400 文字、タイトルは空でなく、タイトルも重複しない', () => {
    const problems: string[] = [];
    for (const d of DOCS) {
      if (d.title.trim() === '') problems.push(`${d.docId}: タイトルが空`);
      if (d.content.length < 150 || d.content.length > 400) problems.push(`${d.docId}: 本文 ${d.content.length} 文字`);
    }
    expect(problems).toEqual([]);
    expect(new Set(DOCS.map((d) => d.title)).size).toBe(DOCS.length);
  });

  it('エリアは 2 つと _global だけで、どれにも文書がある', () => {
    expect(AREA_IDS).toEqual([AREA_MAIN, AREA_DOME]);
    const areas = [AREA_MAIN, AREA_DOME, GLOBAL_AREA_ID];
    expect(DOCS.filter((d) => !areas.includes(d.areaId)).map((d) => d.docId)).toEqual([]);
    const counts = areas.map((a) => DOCS.filter((d) => d.areaId === a).length);
    expect(counts.every((n) => n >= 5)).toBe(true);
  });

  it('個人情報（電話番号・メールアドレス・URL）を含まない', () => {
    const offenders = DOCS.filter((d) => /\d{2,4}-\d{2,4}-\d{3,4}|@|https?:\/\//.test(`${d.title}${d.content}`)).map((d) => d.docId);
    expect(offenders).toEqual([]);
  });

  it('renderDocText は `${title}\\n\\n${content}\\n`', () => {
    const d = DOCS[0];
    expect(renderDocText(d)).toBe(`${d.title}\n\n${d.content}\n`);
  });
});

describe('QUESTIONS', () => {
  it('40〜60 件で、id と text は重複しない', () => {
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(40);
    expect(QUESTIONS.length).toBeLessThanOrEqual(60);
    expect(new Set(QUESTIONS.map((x) => x.id)).size).toBe(QUESTIONS.length);
    expect(new Set(QUESTIONS.map((x) => x.text)).size).toBe(QUESTIONS.length);
  });

  it('areaId は 2 つのエリアのどちらか', () => {
    expect(QUESTIONS.filter((x) => ![AREA_MAIN, AREA_DOME].includes(x.areaId)).map((x) => x.id)).toEqual([]);
  });

  it('expectedDocIds は存在する文書で、重複せず、質問のエリアか _global の文書', () => {
    const problems: string[] = [];
    for (const x of QUESTIONS) {
      if (new Set(x.expectedDocIds).size !== x.expectedDocIds.length) problems.push(`${x.id}: expectedDocIds が重複`);
      for (const id of x.expectedDocIds) {
        const doc = docById.get(id);
        if (!doc) problems.push(`${x.id}: ${id} が文書にありません`);
        else if (![x.areaId, GLOBAL_AREA_ID].includes(doc.areaId)) problems.push(`${x.id}: ${id} は別エリアの文書です`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('negative だけ expectedDocIds が空で、それ以外は 1〜2 件', () => {
    const bad = QUESTIONS.filter((x) =>
      x.category === 'negative' ? x.expectedDocIds.length !== 0 : x.expectedDocIds.length < 1 || x.expectedDocIds.length > 2,
    ).map((x) => x.id);
    expect(bad).toEqual([]);
  });

  it('6 つの種類がすべてあり、それぞれ 6 件以上', () => {
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c, QUESTIONS.filter((x) => x.category === c).length]));
    expect(Object.values(counts).every((n) => n >= 6)).toBe(true);
    expect(Object.keys(counts)).toHaveLength(6);
  });

  it('半分以上の文書は、どれかの質問の正解になる', () => {
    const used = new Set(QUESTIONS.flatMap((x) => x.expectedDocIds));
    expect(DOCS.filter((d) => used.has(d.docId)).length).toBeGreaterThanOrEqual(DOCS.length * 0.5);
  });

  it('言い換えの質問の語は、正解の文書にそのままは含まれない', () => {
    const forbidden: Array<[string, string]> = [
      ['お手洗い', 'g-toilet'],
      ['乳母車', 'g-stroller'],
      ['ミルク', 'g-nursing'],
      ['インターネット', 'g-wifi'],
      ['車椅子', 'g-wheelchair'],
    ];
    const offenders = forbidden
      .filter(([word, id]) => `${docById.get(id)?.title}${docById.get(id)?.content}`.includes(word))
      .map(([word, id]) => `${id} に "${word}"`);
    expect(offenders).toEqual([]);
  });
});
