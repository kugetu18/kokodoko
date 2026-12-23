import { describe, expect, it } from 'vitest';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import { toStrictJsonSchema } from './strictJsonSchema';
import type { JsonSchema } from './types';

describe('toStrictJsonSchema', () => {
  it('Stage1 のスキーマを strict に変換する', () => {
    expect(toStrictJsonSchema(STAGE1_SCHEMA)).toEqual({
      type: 'object',
      properties: {
        spotIds: { type: 'array', items: { type: 'string' } },
        needsKnowledge: { type: 'boolean' },
        questionKind: { type: 'string' },
      },
      required: ['spotIds', 'needsKnowledge', 'questionKind'],
      additionalProperties: false,
    });
  });

  it('Stage2 のスキーマは入れ子の object にも additionalProperties: false を付ける', () => {
    expect(toStrictJsonSchema(STAGE2_SCHEMA)).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string' },
        spots: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, name: { type: 'string' } },
            required: ['id', 'name'],
            additionalProperties: false,
          },
        },
      },
      required: ['text', 'spots'],
      additionalProperties: false,
    });
  });

  it('キーの順序が固定で、同じ入力は常に同じ JSON 文字列になる', () => {
    const a = JSON.stringify(toStrictJsonSchema(STAGE2_SCHEMA));
    const b = JSON.stringify(toStrictJsonSchema(structuredClone(STAGE2_SCHEMA)));
    expect(a).toBe(b);
    // object のキー順: type → properties → required → additionalProperties
    expect(Object.keys(toStrictJsonSchema(STAGE1_SCHEMA))).toEqual([
      'type',
      'properties',
      'required',
      'additionalProperties',
    ]);
  });

  it('入力のキーの書き順が違っても、type / properties / required / additionalProperties の順で出す', () => {
    const schema = {
      required: ['a'],
      properties: { a: { type: 'integer' } },
      type: 'object',
    } as JsonSchema;
    expect(JSON.stringify(toStrictJsonSchema(schema))).toBe(
      '{"type":"object","properties":{"a":{"type":"integer"}},"required":["a"],"additionalProperties":false}',
    );
  });

  it('number / integer / boolean / string の葉を扱える', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        n: { type: 'number' },
        i: { type: 'integer' },
        b: { type: 'boolean' },
        s: { type: 'string' },
      },
      required: ['n', 'i', 'b', 's'],
    };
    expect(toStrictJsonSchema(schema).properties).toEqual({
      n: { type: 'number' },
      i: { type: 'integer' },
      b: { type: 'boolean' },
      s: { type: 'string' },
    });
  });

  it('required は入力の配列と別のインスタンスにコピーする', () => {
    const required = ['a'];
    const out = toStrictJsonSchema({ type: 'object', properties: { a: { type: 'string' } }, required });
    expect(out.required).toEqual(['a']);
    expect(out.required).not.toBe(required);
  });

  it('properties が空の object は required: [] で通る', () => {
    expect(toStrictJsonSchema({ type: 'object', properties: {}, required: [] })).toEqual({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    });
  });

  it('required が無ければ throw する', () => {
    expect(() =>
      toStrictJsonSchema({ type: 'object', properties: { a: { type: 'string' } } }),
    ).toThrow(/required がありません/);
  });

  it('required が properties より少なければ throw する', () => {
    expect(() =>
      toStrictJsonSchema({
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        required: ['a'],
      }),
    ).toThrow(/一致しません/);
  });

  it('required に properties に無いキーがあれば throw する', () => {
    expect(() =>
      toStrictJsonSchema({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a', 'zzz'],
      }),
    ).toThrow(/一致しません/);
  });

  it('required のキーが重複していれば throw する', () => {
    expect(() =>
      toStrictJsonSchema({
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        required: ['a', 'a'],
      }),
    ).toThrow(/一致しません/);
  });

  it('入れ子の object の required が不一致でも throw し、場所を示す', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        spots: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' } }, required: [] },
        },
      },
      required: ['spots'],
    };
    expect(() => toStrictJsonSchema(schema)).toThrow(/\$\.spots\[\]/);
  });

  it('ルートが配列なら throw する', () => {
    expect(() => toStrictJsonSchema({ type: 'array', items: { type: 'string' } })).toThrow(
      /ルートは object/,
    );
  });

  it('ルートが string なら throw する', () => {
    expect(() => toStrictJsonSchema({ type: 'string' })).toThrow(/ルートは object/);
  });
});
