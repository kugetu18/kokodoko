import { describe, expect, it } from 'vitest';
import { byCreatedAtAsc, byCreatedAtDesc, compareIds, createdAtOf } from './sort';

describe('createdAtOf', () => {
  it('数値はそのまま、数値でない値・欠落は 0', () => {
    expect(createdAtOf({ createdAt: 5 })).toBe(5);
    expect(createdAtOf({ createdAt: '5' })).toBe(0);
    expect(createdAtOf({ createdAt: null })).toBe(0);
    expect(createdAtOf({})).toBe(0);
  });
});

describe('compareIds', () => {
  it('辞書順で小さければ負、大きければ正、同じなら 0', () => {
    expect(compareIds({ id: 'a' }, { id: 'b' })).toBe(-1);
    expect(compareIds({ id: 'b' }, { id: 'a' })).toBe(1);
    expect(compareIds({ id: 'a' }, { id: 'a' })).toBe(0);
  });
});

describe('byCreatedAtAsc / byCreatedAtDesc', () => {
  const items = [
    { id: 'c', createdAt: 2 },
    { id: 'b', createdAt: 1 },
    { id: 'a', createdAt: 2 },
    { id: 'z' },
  ];

  it('昇順は createdAt の小さい順で、同値は id 昇順（createdAt が無いものは 0 として先頭）', () => {
    expect([...items].sort(byCreatedAtAsc).map((i) => i.id)).toEqual(['z', 'b', 'a', 'c']);
  });

  it('降順は createdAt の大きい順で、同値は id 昇順（createdAt が無いものは 0 として末尾）', () => {
    expect([...items].sort(byCreatedAtDesc).map((i) => i.id)).toEqual(['a', 'c', 'b', 'z']);
  });
});
