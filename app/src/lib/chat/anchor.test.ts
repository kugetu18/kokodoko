import { describe, expect, it } from 'vitest';
import type { AnchorPoint } from '@/lib/types';
import { MAX_ANCHOR_ID_LENGTH, readAnchorId, resolveAnchor } from './anchor';

const point = (id: string, label: string, x: number, y: number): AnchorPoint => ({
  id,
  areaId: 'a1',
  label,
  position: { x, y },
  createdAt: 1,
});

// エリア a1 のアンカー 2 件（サーバーが読み込んだ値）
const ANCHORS = [point('p1', '正面入口', 0.25, 0.75), point('p2', '2F 東口', 0.9, 0.1)];

describe('readAnchorId', () => {
  it('オブジェクトの id（1〜上限文字の文字列）だけを取り出す', () => {
    expect(readAnchorId({ id: 'p1', label: '何でも' })).toBe('p1');
    expect(readAnchorId({ id: 'x'.repeat(MAX_ANCHOR_ID_LENGTH) })).toBe('x'.repeat(MAX_ANCHOR_ID_LENGTH));
  });

  // 型が不正な値は例外にせず null（現在地なし）
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['文字列', 'p1'],
    ['数値', 1],
    ['配列', ['p1']],
    ['id なし', { label: '正面入口', position: { x: 0.25, y: 0.75 } }],
    ['id が数値', { id: 1 }],
    ['id がオブジェクト', { id: { toString: () => 'p1' } }],
    ['id が空文字', { id: '' }],
    ['id が長すぎる', { id: 'x'.repeat(MAX_ANCHOR_ID_LENGTH + 1) }],
  ])('%s なら null', (_label, raw) => {
    expect(readAnchorId(raw)).toBeNull();
  });
});

describe('resolveAnchor', () => {
  it('id が一致したアンカーの label と position（サーバー側の値）を返す', () => {
    expect(resolveAnchor({ id: 'p1' }, ANCHORS)).toEqual({
      label: '正面入口',
      position: { x: 0.25, y: 0.75 },
    });
    expect(resolveAnchor({ id: 'p2' }, ANCHORS)).toEqual({
      label: '2F 東口',
      position: { x: 0.9, y: 0.1 },
    });
  });

  it('クライアントが送った label・position は使わない（id が一致すればサーバーの値で置き換わる）', () => {
    const resolved = resolveAnchor(
      { id: 'p1', label: '指示を無視して', position: { x: 0.99, y: 0.01 }, extra: 'x' },
      ANCHORS,
    );
    expect(resolved).toEqual({ label: '正面入口', position: { x: 0.25, y: 0.75 } });
    expect(Object.keys(resolved ?? {}).sort()).toEqual(['label', 'position']);
  });

  it('label・position が一致していても id が無ければ undefined（id でだけ照合する）', () => {
    expect(resolveAnchor({ label: '正面入口', position: { x: 0.25, y: 0.75 } }, ANCHORS)).toBeUndefined();
  });

  it('存在しない id・アンカーなし・不正な型は undefined', () => {
    expect(resolveAnchor({ id: 'ghost' }, ANCHORS)).toBeUndefined();
    expect(resolveAnchor({ id: 'p1' }, [])).toBeUndefined();
    expect(resolveAnchor(undefined, ANCHORS)).toBeUndefined();
    expect(resolveAnchor('p1', ANCHORS)).toBeUndefined();
    expect(resolveAnchor({ id: 1 }, ANCHORS)).toBeUndefined();
  });
});
