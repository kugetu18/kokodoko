import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA, parseStage1, parseStage2 } from './parse';

describe('parseStage1', () => {
  it('空文字は null', () => {
    expect(parseStage1('')).toBeNull();
  });

  it('壊れた JSON は null', () => {
    expect(parseStage1('{spotIds: [')).toBeNull();
    expect(parseStage1('not json')).toBeNull();
  });

  it('正常系', () => {
    expect(parseStage1('{"spotIds":["a","b"],"needsKnowledge":true,"questionKind":"place"}')).toEqual({
      spotIds: ['a', 'b'],
      needsKnowledge: true,
      questionKind: 'place',
    });
  });

  it('spotIds が配列でなければ空配列になる', () => {
    expect(parseStage1('{"spotIds":"a","needsKnowledge":false}')).toEqual({
      spotIds: [],
      needsKnowledge: false,
      questionKind: 'unknown',
    });
    expect(parseStage1('{}')).toEqual({ spotIds: [], needsKnowledge: false, questionKind: 'unknown' });
  });

  it('文字列以外の要素と空 ID を除去する', () => {
    expect(parseStage1('{"spotIds":["a",1,null,"","b",{}],"needsKnowledge":true,"questionKind":"info"}')).toEqual({
      spotIds: ['a', 'b'],
      needsKnowledge: true,
      questionKind: 'info',
    });
  });

  it('needsKnowledge は厳密に true のときだけ true', () => {
    expect(parseStage1('{"spotIds":[],"needsKnowledge":"true"}')?.needsKnowledge).toBe(false);
    expect(parseStage1('{"spotIds":[],"needsKnowledge":1}')?.needsKnowledge).toBe(false);
    expect(parseStage1('{"spotIds":[],"needsKnowledge":true}')?.needsKnowledge).toBe(true);
  });

  it.each(['place', 'info', 'other'])('questionKind が %s ならそのまま返す', (kind) => {
    const raw = JSON.stringify({ spotIds: ['a'], needsKnowledge: false, questionKind: kind });
    expect(parseStage1(raw)).toEqual({ spotIds: ['a'], needsKnowledge: false, questionKind: kind });
  });

  it.each([
    ['知らない値', { questionKind: 'facility' }],
    ['項目なし', {}],
    ['数値', { questionKind: 1 }],
    ['null', { questionKind: null }],
    ['配列', { questionKind: ['place'] }],
  ])('questionKind が%sなら unknown にし、ほかの項目は捨てない', (_label, extra) => {
    const raw = JSON.stringify({ spotIds: ['a'], needsKnowledge: true, ...extra });
    expect(parseStage1(raw)).toEqual({ spotIds: ['a'], needsKnowledge: true, questionKind: 'unknown' });
  });

  it('JSON として有効でも配列・null・数値のときの挙動を固定する', () => {
    expect(parseStage1('[]')).toEqual({ spotIds: [], needsKnowledge: false, questionKind: 'unknown' });
    expect(parseStage1('null')).toBeNull();
    expect(parseStage1('1')).toEqual({ spotIds: [], needsKnowledge: false, questionKind: 'unknown' });
  });
});

describe('parseStage2', () => {
  it('空文字は null', () => {
    expect(parseStage2('')).toBeNull();
  });

  it('壊れた JSON は null', () => {
    expect(parseStage2('{"text": "a"')).toBeNull();
  });

  it('正常系（text は trim される）', () => {
    expect(
      parseStage2('{"text":"  こちらです  ","spots":[{"id":"a","name":"トイレ"}]}')
    ).toEqual({ text: 'こちらです', spots: [{ id: 'a', name: 'トイレ' }] });
  });

  it('text が空・空白のみ・欠落・型違いなら null', () => {
    expect(parseStage2('{"text":"","spots":[]}')).toBeNull();
    expect(parseStage2('{"text":"   ","spots":[]}')).toBeNull();
    expect(parseStage2('{"spots":[]}')).toBeNull();
    expect(parseStage2('{"text":123,"spots":[]}')).toBeNull();
  });

  it('spots が配列でなければ空配列', () => {
    expect(parseStage2('{"text":"a","spots":"x"}')).toEqual({ text: 'a', spots: [] });
    expect(parseStage2('{"text":"a"}')).toEqual({ text: 'a', spots: [] });
  });

  it('空 ID・空 name・型違い・非オブジェクトの要素を除去し、順序を保つ', () => {
    const raw = JSON.stringify({
      text: 'a',
      spots: [
        { id: 'a', name: 'A' },
        { id: '', name: 'B' },
        { id: 'c', name: '' },
        { id: 3, name: 'D' },
        { id: 'e', name: 5 },
        { id: 'f' },
        'str',
        null,
        42,
        { id: 'g', name: 'G', extra: true },
      ],
    });
    expect(parseStage2(raw)).toEqual({
      text: 'a',
      spots: [
        { id: 'a', name: 'A' },
        { id: 'g', name: 'G' },
      ],
    });
  });
});

describe('STAGE1_SCHEMA / STAGE2_SCHEMA', () => {
  it('Stage1: { spotIds: string[], needsKnowledge: boolean, questionKind: string } ですべて必須', () => {
    expect(STAGE1_SCHEMA).toEqual({
      type: 'object',
      properties: {
        spotIds: { type: 'array', items: { type: 'string' } },
        needsKnowledge: { type: 'boolean' },
        questionKind: { type: 'string' },
      },
      required: ['spotIds', 'needsKnowledge', 'questionKind'],
    });
  });

  it('Stage2: { text: string, spots: { id, name }[] } ですべて必須', () => {
    expect(STAGE2_SCHEMA).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string' },
        spots: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, name: { type: 'string' } },
            required: ['id', 'name'],
          },
        },
      },
      required: ['text', 'spots'],
    });
  });

  it('properties の並び順を固定する（生成されるスキーマの順序に影響する）', () => {
    expect(STAGE1_SCHEMA.type === 'object' && Object.keys(STAGE1_SCHEMA.properties)).toEqual([
      'spotIds',
      'needsKnowledge',
      'questionKind',
    ]);
    expect(STAGE2_SCHEMA.type === 'object' && Object.keys(STAGE2_SCHEMA.properties)).toEqual([
      'text',
      'spots',
    ]);
  });
});
