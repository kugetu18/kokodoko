// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import MapEditor from '@/components/MapEditor';
import { mergeLabelCatalog } from '@/lib/labelCatalog';
import type { Area, Spot, SpotLabelDefinition } from '@/lib/types';

// マップ画像があるエリア（無いと、エディタは一覧を出さない）
const area: Area = { id: 'a1', name: 'エリア', mapImagePath: 'maps/a1.webp', createdAt: 0 };

// コードに書いた定番の一覧（足した分は 0 個）
const { catalog } = mergeLabelCatalog([]);

// 前の試験の描画が残ると、同じ見出しが複数見つかるので片付ける
afterEach(cleanup);

/** 名前とラベルだけが違うスポットを作る。登録順は並べた順。 */
function makeSpots(entries: ReadonlyArray<[string, string[]]>): Spot[] {
  return entries.map(([name, labels], index) => ({
    id: `s${index}`,
    areaId: area.id,
    name,
    labels,
    description: '',
    position: { x: 0.5, y: 0.5 },
    createdAt: index,
  }));
}

/** エディタを描き、「ラベル順」にしたときの一覧の行（名前とラベル）を返す。 */
function rowsSortedByLabel(spots: Spot[], labelCatalog: readonly SpotLabelDefinition[]): string[] {
  render(createElement(MapEditor, { area, initialSpots: spots, initialAnchors: [], labelCatalog }));
  fireEvent.change(screen.getByRole('combobox', { name: '並び替え' }), { target: { value: 'label' } });
  // 「編集」はスポットの一覧の行にだけあるので、そこから行をたどる
  return screen
    .getAllByRole('button', { name: '編集' })
    .map((button) => button.closest('li')?.querySelector('.truncate')?.textContent ?? '');
}

describe('MapEditor の「ラベル順」', () => {
  it('書き方だけが違う語は、定番の語と同じ順番になる', () => {
    // 定番の並びは トイレ → ATM → AED。自由ラベルだけ・ラベル無しは末尾で、その中は名前順
    const spots = makeSpots([
      ['う', ['夜の写真映え']],
      ['え', ['AED']],
      ['お', ['ａｔｍ']],
      ['か', ['静か', 'トイレ']],
      ['あ', []],
    ]);
    expect(rowsSortedByLabel(spots, catalog)).toEqual([
      'か[静か, トイレ]',
      'お[ａｔｍ]',
      'え[AED]',
      'あ[-]',
      'う[夜の写真映え]',
    ]);
  });

  it('順番は、渡した定番の一覧で決まる', () => {
    const spots = makeSpots([
      ['あ', ['トイレ']],
      ['い', ['AED']],
    ]);
    const reversed = [...catalog].reverse();
    expect(rowsSortedByLabel(spots, reversed)).toEqual(['い[AED]', 'あ[トイレ]']);
  });
});

describe('MapEditor のラベルの入力欄', () => {
  it('渡した定番の一覧が、ラベルの選択ボタンに並ぶ', () => {
    const added = mergeLabelCatalog([{ id: 'l1', value: 'VR体験', layer: 'equipment', createdAt: 0 }]);
    render(createElement(MapEditor, { area, initialSpots: [], initialAnchors: [], labelCatalog: added.catalog }));
    expect(screen.getByRole('button', { name: 'VR体験' })).toBeTruthy();
  });
});
