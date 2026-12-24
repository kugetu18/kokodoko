import { describe, expect, it } from 'vitest';
import {
  addSelectedLabel,
  isLabelSelected,
  removeSelectedLabel,
  toggleSelectedLabel,
} from '@/components/admin/labelSelection';

// 同じ語が 2 つの書き方で付いていて、ほかの語も付いている状態
const selected = ['ＡＴＭ', 'atm', 'トイレ'];

describe('isLabelSelected', () => {
  it('書き方だけが違う語が付いていれば、選択中とみなす', () => {
    expect(isLabelSelected(['ＡＴＭ'], 'ATM')).toBe(true);
  });

  it('別の語は選択中にしない', () => {
    expect(isLabelSelected(selected, '多目的トイレ')).toBe(false);
    expect(isLabelSelected([], 'ATM')).toBe(false);
  });
});

describe('addSelectedLabel', () => {
  it('前後の空白を除き、入力した文字のまま末尾に足す', () => {
    expect(addSelectedLabel(['トイレ'], '  ＶＲ  ')).toEqual(['トイレ', 'ＶＲ']);
  });

  it.each(['', '   ', 'ATM', 'ａｔｍ', ' トイレ '])(
    '空の入力と、同じ語がもう付いている「%s」は、渡した配列をそのまま返す',
    (input) => {
      expect(addSelectedLabel(selected, input)).toBe(selected);
    },
  );
});

describe('toggleSelectedLabel', () => {
  it('付いていなければ、選んだ文字を末尾に足す', () => {
    expect(toggleSelectedLabel(['トイレ'], 'ATM')).toEqual(['トイレ', 'ATM']);
  });

  it('付いていれば、書き方の違うものも全部外し、ほかの語は残す', () => {
    expect(toggleSelectedLabel(selected, 'ATM')).toEqual(['トイレ']);
  });

  it('渡した配列は書き換えない', () => {
    toggleSelectedLabel(selected, 'ATM');
    expect(selected).toEqual(['ＡＴＭ', 'atm', 'トイレ']);
  });
});

describe('removeSelectedLabel', () => {
  it('指定した 1 個だけを外し、書き方の違う同じ語は残す', () => {
    expect(removeSelectedLabel(selected, 'ＡＴＭ')).toEqual(['atm', 'トイレ']);
    expect(selected).toEqual(['ＡＴＭ', 'atm', 'トイレ']);
  });
});
