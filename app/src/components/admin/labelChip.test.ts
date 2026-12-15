import { describe, expect, it } from 'vitest';
import { FREE_LABEL_BADGE, getLabelChipView } from '@/components/admin/labelChip';

describe('getLabelChipView', () => {
  it('バッジの文言は「自由」', () => {
    expect(FREE_LABEL_BADGE).toBe('自由');
  });

  it('自由ラベルにはバッジ「自由」が付き、表示名は入力どおりで「○」を含まない', () => {
    const view = getLabelChipView('夜の写真映え');
    expect(view).toEqual({ isCatalog: false, display: '夜の写真映え', badge: '自由' });
    expect(view.display).not.toContain('○');
  });

  it('カタログのラベルにはバッジが付かない', () => {
    expect(getLabelChipView('トイレ')).toEqual({ isCatalog: true, display: 'トイレ', badge: null });
  });

  it('おむつ替えはカタログ扱いでバッジが付かない', () => {
    expect(getLabelChipView('おむつ替え')).toEqual({
      isCatalog: true,
      display: 'おむつ替え',
      badge: null,
    });
  });

  it('多目的トイレはカタログ扱いでバッジが付かない', () => {
    expect(getLabelChipView('多目的トイレ')).toEqual({
      isCatalog: true,
      display: '多目的トイレ',
      badge: null,
    });
  });
});
