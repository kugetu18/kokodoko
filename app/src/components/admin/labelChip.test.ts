import { describe, expect, it } from 'vitest';
import { FREE_LABEL_BADGE, getLabelChipView } from '@/components/admin/labelChip';
import { createLabelIndex, mergeLabelCatalog } from '@/lib/labelCatalog';

// コードに書いた定番の一覧（足した分は 0 個）を引く補助
const catalogIndex = createLabelIndex(mergeLabelCatalog([]).catalog);

describe('getLabelChipView', () => {
  it('バッジの文言は「自由」', () => {
    expect(FREE_LABEL_BADGE).toBe('自由');
  });

  it('自由ラベルにはバッジ「自由」が付き、表示名は入力どおりで「○」を含まない', () => {
    const view = getLabelChipView('夜の写真映え', catalogIndex);
    expect(view).toEqual({ isCatalog: false, display: '夜の写真映え', badge: '自由' });
    expect(view.display).not.toContain('○');
  });

  it.each(['トイレ', 'おむつ替え', '多目的トイレ'])('定番のラベル「%s」にはバッジが付かない', (label) => {
    expect(getLabelChipView(label, catalogIndex)).toEqual({ isCatalog: true, display: label, badge: null });
  });

  it.each(['ＡＴＭ', 'atm', 'ａｔｍ'])(
    '定番と書き方だけが違う「%s」にはバッジが付かず、表示は付いている文字のまま',
    (label) => {
      expect(getLabelChipView(label, catalogIndex)).toEqual({ isCatalog: true, display: label, badge: null });
    },
  );

  it('渡した一覧に無ければ、コードの定番の語でも自由ラベルになる', () => {
    expect(getLabelChipView('トイレ', createLabelIndex([])).badge).toBe('自由');
  });
});
