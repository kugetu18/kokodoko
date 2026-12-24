// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories, type MemorySeed } from '@/lib/data/memory';
import { SPOT_CATEGORIES, type AnchorPoint, type Area, type Spot } from '@/lib/types';
import { loadAreaEditView } from './loadAreaEditView';
import AreaDetail from './page';

// 画面の部品が使うルーターと、エリアが無いときの処理を偽物にする
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error('not found');
  },
}));

const area: Area = { id: 'a1', name: '1 階', mapImagePath: 'maps/a1.webp', createdAt: 0 };
const spot: Spot = {
  id: 's1',
  areaId: 'a1',
  name: '体験の部屋',
  labels: ['ＶＲ'],
  description: '',
  position: { x: 0.5, y: 0.5 },
  createdAt: 0,
};
const anchor: AnchorPoint = { id: 'q1', areaId: 'a1', label: '入口', position: { x: 0.1, y: 0.1 }, createdAt: 0 };
const VR = { id: 'l1', value: 'VR', layer: 'equipment', createdAt: 0 };
const seed: MemorySeed = {
  areas: [area],
  spots: [spot],
  anchorPoints: [anchor],
  labelCatalog: { items: [VR], updatedAt: 0 },
};

/** 足した分を読めなかったときの知らせ。 */
const NOTICE = '足した定番を読めませんでした。『自由』と出ることがあります';

let logs: Array<Record<string, unknown>>;

// ログの出力先を差し替えて中身を集める
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
});

afterEach(() => {
  cleanup();
  __setRepositoriesForTest(null);
});

/** 保存先を差し込む。 */
function useRepos(value: MemorySeed) {
  const repos = createMemoryRepositories(value);
  __setRepositoriesForTest(repos);
  return repos;
}

describe('loadAreaEditView', () => {
  it('コードの分と足した分を合わせた一覧を返す', async () => {
    useRepos(seed);
    const view = await loadAreaEditView('a1');
    expect(view).toMatchObject({ area: { id: 'a1' }, spots: [{ id: 's1' }], anchors: [{ id: 'q1' }] });
    expect(view?.labelCatalogFailed).toBe(false);
    expect(view?.labelCatalog).toHaveLength(SPOT_CATEGORIES.length + 1);
    expect(view?.labelCatalog.map(({ value }) => value)).toContain('VR');
    expect(logs).toEqual([]);
  });

  it('エリアが無ければ null', async () => {
    useRepos(seed);
    expect(await loadAreaEditView('none')).toBeNull();
  });

  it.each<[string, unknown, string]>([
    ['Error', new Error('firestore down'), 'firestore down'],
    ['Error 以外', 'plain failure', 'plain failure'],
  ])('足した分だけが読めないとき（%s）は、コードの分だけを返し、error のログを 1 回出す', async (_name, thrown, error) => {
    vi.spyOn(useRepos(seed).labelCatalog, 'get').mockRejectedValue(thrown);
    const view = await loadAreaEditView('a1');
    // スポットと QR は読めている
    expect(view).toMatchObject({ spots: [{ id: 's1' }], anchors: [{ id: 'q1' }], labelCatalogFailed: true });
    expect(view?.labelCatalog).toEqual(SPOT_CATEGORIES);
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.label_catalog.read_failed', severity: 'ERROR', error }),
    ]);
  });

  it('崩れた項目があるときは、残りの項目でふつうに返す', async () => {
    useRepos({ ...seed, labelCatalog: { items: [{ id: 'broken' }, VR], updatedAt: 0 } });
    const view = await loadAreaEditView('a1');
    expect(view?.labelCatalogFailed).toBe(false);
    expect(view?.labelCatalog.map(({ value }) => value)).toContain('VR');
  });

  it('スポットや QR が読めないときは、今までどおり失敗する', async () => {
    vi.spyOn(useRepos(seed).spots, 'list').mockRejectedValue(new Error('spots down'));
    await expect(loadAreaEditView('a1')).rejects.toThrow('spots down');
    vi.spyOn(useRepos(seed).anchorPoints, 'list').mockRejectedValue(new Error('anchors down'));
    await expect(loadAreaEditView('a1')).rejects.toThrow('anchors down');
  });
});

describe('エリアの編集画面', () => {
  /** 画面を描く。 */
  async function renderPage() {
    render(await AreaDetail({ params: Promise.resolve({ areaId: 'a1' }) }));
  }

  it('足したラベルを、ラベルのボタンに出す。知らせは出さない', async () => {
    useRepos(seed);
    await renderPage();
    expect(screen.getByRole('button', { name: 'VR' })).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('足した語と書き方だけが違うラベルには「自由」が付かず、チップの文字は付いているまま', async () => {
    useRepos(seed);
    await renderPage();
    // 「編集」を押すと、次の描画の時に欄や地図の位置を合わせる処理が予約される。jsdom には要る機能（scrollTo・matchMedia）が
    // 無く、試験が終わった後に動いて例外になることもあるので、予約させない（ここで見るラベルの表示には関わらない）
    vi.stubGlobal('requestAnimationFrame', () => 0);
    // 最初の「編集」がスポットの行
    fireEvent.click(screen.getAllByRole('button', { name: '編集' })[0]);
    const chip = screen.getByRole('button', { name: 'ＶＲ を削除' }).parentElement;
    expect(chip?.textContent).toBe('ＶＲ×');
  });

  it('足した分だけが読めないときも画面を出し、もとからある定番のボタンと、知らせの文を出す', async () => {
    vi.spyOn(useRepos(seed).labelCatalog, 'get').mockRejectedValue(new Error('firestore down'));
    await renderPage();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'トイレ' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'VR' })).toBeNull();
    // スポットと QR は、読めたものが出ている
    expect(screen.getAllByText('体験の部屋').length).toBeGreaterThan(0);
    expect(screen.getAllByText('入口').length).toBeGreaterThan(0);
  });
});
