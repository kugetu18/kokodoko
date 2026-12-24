import { describe, expect, it } from 'vitest';
import type { AddedLabel } from '@/lib/labelCatalog';
import {
  buildLabelPatch,
  deleteConfirmMessage,
  describeBlockedReason,
  describeSpotCount,
  toFieldValues,
} from './labelsDisplay';
import type { LabelsView } from './loadLabelsView';

const equipment: AddedLabel = { id: 'l1', value: 'VR', layer: 'equipment', description: '体験', createdAt: 0 };
const zoo: AddedLabel = { id: 'l2', value: 'キリン', layer: 'domain', domain: 'zoo', createdAt: 0 };

const okView: LabelsView = {
  catalogFailed: false,
  invalidCount: 0,
  addedCount: 0,
  spotCountsFailed: false,
  added: [],
  duplicated: [],
  inCode: [],
};

describe('describeBlockedReason', () => {
  it('読めていて、崩れた項目も無ければ null（変更できる）', () => {
    expect(describeBlockedReason(okView)).toBeNull();
    // スポットだけが読めないのは、一覧の変更を全部止める理由にはしない
    expect(describeBlockedReason({ ...okView, spotCountsFailed: true })).toBeNull();
  });

  it('読めなかったときと、読めない項目があるときは、理由を返す', () => {
    expect(describeBlockedReason({ ...okView, catalogFailed: true })).toContain('足した定番を読めませんでした');
    expect(describeBlockedReason({ ...okView, invalidCount: 2 })).toBe(
      '読めない項目が 2 個あります。直るまで変更できません',
    );
  });
});

describe('describeSpotCount', () => {
  it('0 か所と、数が分からないことを区別する', () => {
    expect(describeSpotCount(0)).toBe('スポット 0 か所');
    expect(describeSpotCount(null)).toBe('スポットの数は不明');
  });
});

describe('deleteConfirmMessage', () => {
  it('付いている数と、「自由」の印が付くことを伝える', () => {
    const message = deleteConfirmMessage({ label: equipment, spotCount: 3, staysInCatalog: false }, 3);
    expect(message).toContain('「VR」を消しますか？');
    expect(message).toContain('3 か所のスポット');
    expect(message).toContain('「自由」の印が付きます');
  });

  it('同じ語が定番に残るときは、見え方が変わらないことを伝える', () => {
    const message = deleteConfirmMessage({ label: equipment, spotCount: 3, staysInCatalog: true }, 3);
    expect(message).toContain('3 か所のスポット');
    expect(message).toContain('見え方は変わりません');
    expect(message).not.toContain('「自由」');
  });

  it('どこにも付いていなければ、そのことだけを伝える', () => {
    expect(deleteConfirmMessage({ label: equipment, spotCount: 0, staysInCatalog: false }, 0)).toBe(
      '「VR」を消しますか？\nこのラベルが付いているスポットはありません。',
    );
  });
});

describe('buildLabelPatch', () => {
  it('何も変えていなければ null', () => {
    expect(buildLabelPatch(equipment, toFieldValues(equipment))).toBeNull();
    // 前後の空白だけの違いは、変えたことにしない
    expect(buildLabelPatch(equipment, { ...toFieldValues(equipment), description: ' 体験 ' })).toBeNull();
  });

  it('変えた項目だけを入れる', () => {
    expect(buildLabelPatch(equipment, { ...toFieldValues(equipment), layer: 'audience' })).toEqual({ layer: 'audience' });
    expect(buildLabelPatch(equipment, { ...toFieldValues(equipment), description: '新しい説明' })).toEqual({
      description: '新しい説明',
    });
    expect(buildLabelPatch(zoo, { ...toFieldValues(zoo), domain: 'shrine' })).toEqual({ domain: 'shrine' });
  });

  it('説明を空にしたら、説明を消す指定にする', () => {
    expect(buildLabelPatch(equipment, { ...toFieldValues(equipment), description: '' })).toEqual({ description: null });
  });

  it('施設タイプは、施設タイプ別のときだけ送る', () => {
    expect(buildLabelPatch(equipment, { layer: 'domain', domain: 'zoo', description: '体験' })).toEqual({
      layer: 'domain',
      domain: 'zoo',
    });
    // 選んでいなければ送らない（保存する側が、選ぶように伝えて断る）
    expect(buildLabelPatch(equipment, { layer: 'domain', domain: '', description: '体験' })).toEqual({ layer: 'domain' });
    // ほかのタブへ移すときは、選択が残っていても送らない
    expect(buildLabelPatch(zoo, { layer: 'equipment', domain: 'shrine', description: '' })).toEqual({ layer: 'equipment' });
  });
});
