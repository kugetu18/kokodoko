// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LabelInput from '@/components/admin/LabelInput';
import { mergeLabelCatalog } from '@/lib/labelCatalog';
import type { SpotLabelDomain } from '@/lib/types';

// コードに書いた定番の一覧（足した分は 0 個）
const { catalog } = mergeLabelCatalog([]);

// 前の試験の描画が残ると、同じ名前のボタンが複数見つかるので片付ける
afterEach(cleanup);

/** 親のフォームの代わり。選んだ結果を持ち直して描き直し、通知された内容も記録する。 */
function renderInput(
  initial: string[],
  { labelCatalog = catalog, domain }: { labelCatalog?: typeof catalog; domain?: SpotLabelDomain } = {},
) {
  const onChange = vi.fn<(next: string[]) => void>();
  function Harness() {
    const [value, setValue] = useState(initial);
    return createElement(LabelInput, {
      value,
      labelCatalog,
      domain,
      onChange: (next: string[]) => {
        onChange(next);
        setValue(next);
      },
    });
  }
  render(createElement(Harness));
  return onChange;
}

/** 選択中チップの文字（バッジがあれば先頭に含まれる。末尾の削除ボタンの「×」は除く）。 */
function chipText(label: string): string {
  const chip = screen.getByRole('button', { name: `${label} を削除` }).parentElement;
  return chip?.textContent?.replace(/×$/, '') ?? '';
}

describe('LabelInput（書き方だけが違う語）', () => {
  it('「自由」の印が付かず、チップの文字は付いている文字のまま', () => {
    renderInput(['ＡＴＭ', '夜の写真映え']);
    expect(chipText('ＡＴＭ')).toBe('ＡＴＭ');
    expect(chipText('夜の写真映え')).toBe('自由夜の写真映え');
  });

  it('定番のボタンは選択中になり、押すと同じ語を全部外す', () => {
    const onChange = renderInput(['ＡＴＭ', 'atm', '夜の写真映え']);
    fireEvent.click(screen.getByRole('button', { name: '✓ ATM' }));
    expect(onChange).toHaveBeenLastCalledWith(['夜の写真映え']);
    // 外した後は、選択中でないボタンに戻る
    expect(screen.getByRole('button', { name: 'ATM' })).toBeTruthy();
  });

  it('チップの「×」は、押した 1 個だけを外す', () => {
    const onChange = renderInput(['ＡＴＭ', 'atm', '夜の写真映え']);
    fireEvent.click(screen.getByRole('button', { name: 'ＡＴＭ を削除' }));
    expect(onChange).toHaveBeenLastCalledWith(['atm', '夜の写真映え']);
    expect(screen.getByRole('button', { name: '✓ ATM' })).toBeTruthy();
  });

  it('自由ラベルの欄から同じ語を足そうとしても増えず、欄は空に戻る', () => {
    const onChange = renderInput(['ＡＴＭ']);
    const input = screen.getByPlaceholderText<HTMLInputElement>('例: ○○祭限定、キリン、夜の写真映え');
    fireEvent.change(input, { target: { value: 'atm' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    // 別の語は足せる
    fireEvent.change(input, { target: { value: ' 夜の写真映え ' } });
    fireEvent.click(screen.getByRole('button', { name: '+ 追加' }));
    expect(onChange).toHaveBeenLastCalledWith(['ＡＴＭ', '夜の写真映え']);
  });

  it('付け方の助言も同じ語とみなす（設備だけなら、対象者か雰囲気を勧める）', () => {
    renderInput(['ＡＴＭ', 'ａｅｄ', 'トイレ']);
    expect(screen.getByText(/「対象者」か「雰囲気」のラベルも/)).toBeTruthy();
  });

  it('施設タイプ別の数の助言も同じ語とみなす（書き方が違っても定番の層で数える）', () => {
    const domainAdded = mergeLabelCatalog([
      { id: 'l1', value: 'VR', layer: 'domain', domain: 'theme-park', createdAt: 0 },
    ]);
    renderInput(['ｖｒ', '絶叫系', 'ホラー系', '静か', '屋内', '屋外'], { labelCatalog: domainAdded.catalog });
    expect(screen.getByText(/「施設タイプ別」のラベルは、主なものだけに/)).toBeTruthy();
    // 6 個以上なので、多めの知らせも出る
    expect(screen.getByText(/多めです/)).toBeTruthy();
  });
});

describe('LabelInput（定番の一覧は渡されたものを使う）', () => {
  // コードの分に 1 個足した一覧
  const added = mergeLabelCatalog([{ id: 'l1', value: 'VR体験', layer: 'equipment', createdAt: 0 }]);

  it('渡した語がボタンに並び、付いていれば印が付かない', () => {
    renderInput(['ＶＲ体験'], { labelCatalog: added.catalog });
    expect(screen.getByRole('button', { name: '✓ VR体験' })).toBeTruthy();
    expect(chipText('ＶＲ体験')).toBe('ＶＲ体験');
    expect(screen.getByRole('tab', { name: '設備 [25]' })).toBeTruthy();
  });

  it('タブと施設タイプの名前を出し、施設タイプ別のタブはその施設の語だけにする', () => {
    renderInput([], { domain: 'zoo' });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '設備 [24]',
      '対象者 [10]',
      '雰囲気 [15]',
      '施設タイプ別 [7]',
    ]);
    expect(screen.getByText('動物園')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '施設タイプ別 [7]' }));
    expect(screen.getByRole('button', { name: '大型動物' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '御朱印' })).toBeNull();
  });
});
