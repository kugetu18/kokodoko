import { describe, expect, it } from 'vitest';
import {
  MAP_GESTURE_IGNORE_ATTR,
  isMapGestureIgnoredTarget,
} from '@/components/visitor/hooks/gestureTarget';

// node の試験には DOM が無いため、closest / contains / parentElement だけを持つ偽の要素を作る。
// tag と attrs で「どのセレクタに当たるか」を決め、parent をたどって closest を再現する。
interface FakeNode {
  tag: string;
  attrs: Record<string, string>;
  parent: FakeNode | null;
  closest(selector: string): FakeNode | null;
}

function matches(node: FakeNode, selector: string): boolean {
  return selector.split(',').some((part) => {
    const sel = part.trim();
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attr) {
      const [, name, value] = attr;
      return name in node.attrs && (value === undefined || node.attrs[name] === value);
    }
    const tagWithAttr = /^([a-z]+)\[([^\]]+)\]$/.exec(sel);
    if (tagWithAttr) return node.tag === tagWithAttr[1] && tagWithAttr[2] in node.attrs;
    return node.tag === sel;
  });
}

function el(tag: string, parent: FakeNode | null = null, attrs: Record<string, string> = {}): FakeNode {
  const node: FakeNode = {
    tag,
    attrs,
    parent,
    closest(selector) {
      for (let n: FakeNode | null = node; n; n = n.parent) if (matches(n, selector)) return n;
      return null;
    },
  };
  return node;
}

// 地図のスクロール領域（container）。contains は自身と子孫で true
function containerOf(root: FakeNode) {
  return {
    contains(other: unknown) {
      for (let n = other as FakeNode | null; n; n = n.parent) if (n === root) return true;
      return false;
    },
  };
}

describe('isMapGestureIgnoredTarget', () => {
  const body = el('body');
  const scroll = el('div', body);
  const container = containerOf(scroll);

  it('地図の画像や余白の上で始まった操作は、地図の操作として扱う', () => {
    const img = el('img', el('div', scroll));
    expect(isMapGestureIgnoredTarget(img, container)).toBe(false);
    expect(isMapGestureIgnoredTarget(scroll, container)).toBe(false);
  });

  it('ボタンの中の図形（svg の path）の上で始まった操作は、扱わない', () => {
    const fabs = el('div', scroll, { [MAP_GESTURE_IGNORE_ATTR]: '' });
    const button = el('button', fabs);
    const path = el('path', el('svg', button));
    expect(isMapGestureIgnoredTarget(path, container)).toBe(true);
  });

  it('無効のボタンでも、目印の属性を持つ外枠の中なら扱わない', () => {
    // ブラウザーによっては無効のボタンを対象にせず外枠を対象にするため、外枠の目印でも判定する
    const fabs = el('div', scroll, { [MAP_GESTURE_IGNORE_ATTR]: '' });
    expect(isMapGestureIgnoredTarget(fabs, container)).toBe(true);
  });

  it.each([
    ['a', { href: '#' }],
    ['input', {}],
    ['select', {}],
    ['textarea', {}],
    ['label', {}],
    ['div', { role: 'button' }],
  ])('押せる要素 %s の上で始まった操作は、扱わない', (tag, attrs) => {
    expect(isMapGestureIgnoredTarget(el(tag, scroll, attrs), container)).toBe(true);
  });

  it('href の無い a や、role が button 以外の要素は押せる要素として扱わない', () => {
    expect(isMapGestureIgnoredTarget(el('a', scroll), container)).toBe(false);
    expect(isMapGestureIgnoredTarget(el('div', scroll, { role: 'img' }), container)).toBe(false);
  });

  it('文字ノード（closest を持たない）は、親要素で判定する', () => {
    const button = el('button', scroll);
    expect(isMapGestureIgnoredTarget({ parentElement: button }, container)).toBe(true);
    expect(isMapGestureIgnoredTarget({ parentElement: null }, container)).toBe(false);
  });

  it('対象が無いときは、地図の操作として扱う', () => {
    expect(isMapGestureIgnoredTarget(null, container)).toBe(false);
    expect(isMapGestureIgnoredTarget(undefined, container)).toBe(false);
  });

  it('押せる要素が地図の領域の外（領域を包む祖先）なら、地図の操作として扱う', () => {
    // 例: 地図全体がボタンの中に置かれた場合でも、地図の操作は止めない
    const outerButton = el('button', body);
    const inner = el('div', outerButton);
    const innerImg = el('img', inner);
    expect(isMapGestureIgnoredTarget(innerImg, containerOf(inner))).toBe(false);
  });

  it('押せる要素が地図の領域そのものなら、地図の操作として扱う', () => {
    // 実際の DOM と同じく、領域の要素自身が contains を持つ（自身を含む）
    const roleButtonContainer = Object.assign(el('div', body, { role: 'button' }), {
      contains: (o: unknown) => o === roleButtonContainer,
    });
    expect(isMapGestureIgnoredTarget(roleButtonContainer, roleButtonContainer)).toBe(false);
  });
});
