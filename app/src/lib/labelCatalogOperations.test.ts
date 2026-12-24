import { describe, expect, it, vi } from 'vitest';
import { captureLogs } from '@/lib/auth/testing';
import type { LabelCatalogChange, LabelCatalogRepository, RawAddedLabelsRecord } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import type { AddedLabel } from './labelCatalog';
import {
  addCatalogLabel,
  BrokenLabelCatalogError,
  readAddedLabels,
  removeCatalogLabel,
  updateCatalogLabel,
} from './labelCatalogOperations';

// 操作の「今」と、それより前の時刻。
const NOW = 2_000;
const BEFORE = 1_000;

/** 保存済みのラベル 1 個。 */
const stored = (id: string, value: string, extra: Partial<AddedLabel> = {}): AddedLabel => ({
  id,
  value,
  layer: 'equipment',
  createdAt: BEFORE,
  ...extra,
});

/** 初期の文書を入れた memory の保存先。 */
const repoOf = (labelCatalog?: RawAddedLabelsRecord) => createMemoryRepositories({ labelCatalog }).labelCatalog;

// 表示のための読み取り：崩れた項目は読み飛ばして知らせ、読めないときは 0 個と取り違えない。
describe('readAddedLabels', () => {
  it('文書が無ければ 0 個で、警告も出さない', async () => {
    const logs = captureLogs();
    expect(await readAddedLabels(repoOf())).toEqual({ items: [], invalidItems: [] });
    expect(logs).toEqual([]);
  });

  it('崩れた項目だけを読み飛ばし、1 個ごとに警告を出す', async () => {
    const logs = captureLogs();
    const good = stored('a', '甲');
    const repo = repoOf({ items: [{ id: 'b', value: '乙', layer: 'unknown', createdAt: 1 }, good, 'x'], updatedAt: 1 });
    expect(await readAddedLabels(repo)).toEqual({
      items: [good],
      invalidItems: [
        { index: 0, id: 'b', problem: 'layer' },
        { index: 2, problem: 'not_object' },
      ],
    });
    // 保存先の画面で探せるように、位置と、読めれば番号を出す。
    const warning = { severity: 'WARNING', event: 'admin.label_catalog.invalid_item' };
    expect(logs).toEqual([
      expect.objectContaining({ ...warning, index: 0, labelId: 'b', problem: 'layer' }),
      expect.objectContaining({ ...warning, index: 2, labelId: null, problem: 'not_object' }),
    ]);
  });

  it('一覧が配列でないときと、保存先が失敗したときは、例外を投げる', async () => {
    await expect(readAddedLabels(repoOf({ items: 'x' }))).rejects.toMatchObject({
      name: 'BrokenLabelCatalogError',
      reason: 'items_not_array',
    });
    // 保存先の例外は、そのまま投げる。
    const failing = repoOf();
    const failure = new Error('firestore down');
    vi.spyOn(failing, 'get').mockRejectedValue(failure);
    await expect(readAddedLabels(failing)).rejects.toBe(failure);
  });
});

// 操作の戻り値と、保存先が処理を呼び直すときの決まり。検査や同時に書く場合は、一覧の決まりと保存先の試験で確かめる。
describe('足す・直す・消す', () => {
  it('操作後の個数を返す。コードに入った分は数えない', async () => {
    // 「トイレ」はコードの一覧にもある語。
    const repo = repoOf({ items: [stored('a', 'トイレ'), stored('b', '乙')], updatedAt: BEFORE });
    expect(await addCatalogLabel(repo, { value: '丙', layer: 'equipment' }, NOW)).toMatchObject({
      ok: true,
      label: { value: '丙', createdAt: NOW },
      addedCount: 2,
    });
    expect(await updateCatalogLabel(repo, 'b', { layer: 'audience' }, NOW)).toMatchObject({
      ok: true,
      label: { id: 'b', layer: 'audience' },
      addedCount: 2,
    });
    expect(await removeCatalogLabel(repo, 'b', NOW)).toMatchObject({ ok: true, label: { id: 'b' }, addedCount: 1 });
    expect(await removeCatalogLabel(repo, 'a', NOW)).toMatchObject({ ok: true, label: { id: 'a' }, addedCount: 1 });
  });

  it('保存先が処理を呼び直しても、足すラベルの番号と日時は変わらない', async () => {
    // 競合を模して、渡された処理を 2 回呼び、書こうとした中身を集める保存先。
    const writes: unknown[] = [];
    const repo: LabelCatalogRepository = {
      get: async () => null,
      transact: async <T>(change: (current: RawAddedLabelsRecord | null) => LabelCatalogChange<T>) => {
        writes.push(change(null).write);
        const { write, result } = change(null);
        writes.push(write);
        return result;
      },
    };
    const result = await addCatalogLabel(repo, { value: '甲', layer: 'equipment' }, NOW);
    if (!result.ok) throw new Error(result.error);
    expect(writes).toEqual([
      { items: [result.label], updatedAt: NOW },
      { items: [result.label], updatedAt: NOW },
    ]);
  });

  it('崩れているときの例外は、理由と、崩れた所の位置を持つ', async () => {
    const repo = repoOf({ items: [stored('a', '甲'), { id: 'b' }], updatedAt: BEFORE });
    const error = await removeCatalogLabel(repo, 'a', NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BrokenLabelCatalogError);
    expect(error).toMatchObject({ reason: 'invalid_item', message: expect.stringContaining('items[1]: value') });
  });
});
