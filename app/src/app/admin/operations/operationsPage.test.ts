// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories } from '@/lib/data/memory';
import { __setChatLogQueryForTest } from '@/lib/ops';
import { createFakeChatLogQuery } from '@/lib/ops/fake';
import type { Spot } from '@/lib/types';
import OperationsPage from './page';

// 「VR」（足した語）と「夜の写真映え」（自由ラベル）が、それぞれ 3 か所に付いている
const spots: Spot[] = [0, 1, 2].map((index) => ({
  id: `s${index}`,
  areaId: 'a1',
  name: `スポット${index}`,
  labels: ['ＶＲ', '夜の写真映え'],
  description: '',
  position: { x: 0.5, y: 0.5 },
  createdAt: index,
}));
const labelCatalog = { items: [{ id: 'l1', value: 'VR', layer: 'equipment', createdAt: 0 }], updatedAt: 0 };

let logs: Array<Record<string, unknown>>;

// ログの出力先と、ログの照会（外のサービスを読む）を偽物にする
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
  __setChatLogQueryForTest(createFakeChatLogQuery());
});

afterEach(() => {
  cleanup();
  __setRepositoriesForTest(null);
  __setChatLogQueryForTest(null);
});

/** 画面を描き、自由ラベルの一覧の枠を返す。 */
async function renderLabelBox() {
  render(await OperationsPage());
  return within(screen.getByRole('heading', { name: /よく使われている自由ラベル/ }).closest('section') as HTMLElement);
}

describe('運用モニタリングの「よく使われている自由ラベル」', () => {
  it('足した語は候補から外れ、残りの行には、名前を入れて足すフォームを開くリンクが付く', async () => {
    __setRepositoriesForTest(createMemoryRepositories({ spots, labelCatalog }));
    const box = await renderLabelBox();
    expect(box.queryByText(/ＶＲ/)).toBeNull();
    expect(box.getByRole('link', { name: '「夜の写真映え」を定番に足す' }).getAttribute('href')).toBe(
      `/admin/labels?name=${encodeURIComponent('夜の写真映え')}`,
    );
    expect(logs).toEqual([]);
  });

  it('足した分だけが読めないときは、候補を隠して失敗の文を出し、ログは 1 回だけ出す', async () => {
    const repos = createMemoryRepositories({ spots, labelCatalog });
    vi.spyOn(repos.labelCatalog, 'get').mockRejectedValue(new Error('firestore down'));
    __setRepositoriesForTest(repos);
    const box = await renderLabelBox();
    expect(box.getByText('データの取得に失敗しました。')).toBeTruthy();
    // 「0 件」の文も、候補も出さない
    expect(box.queryByText(/自由ラベルはありません/)).toBeNull();
    expect(box.queryByRole('link')).toBeNull();
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'admin.operations.fetch_failed',
        source: 'labelPromotionCandidates',
        error: 'firestore down',
      }),
    ]);
  });
});
