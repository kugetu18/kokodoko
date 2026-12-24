// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, Fragment, Suspense, useState, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_LABEL_CHARS, MAX_LABEL_DESCRIPTION_CHARS } from '@/lib/adminLimits';
import { __setRepositoriesForTest } from '@/lib/data';
import { createMemoryRepositories, type MemorySeed } from '@/lib/data/memory';
import type { AddedLabel } from '@/lib/labelCatalog';
import type { Spot } from '@/lib/types';
import { useLabelRequestState } from './LabelRequestProvider';
import { loadLabelsView } from './loadLabelsView';
import LabelsPage from './page';

// 操作が成功したときに、一覧を読み直すことを確かめるための偽のルーター
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

// 足した分。「トイレ」はコードにもある語、「ｖｒ」は先に足した「VR」と同じ語
const VR: AddedLabel = { id: 'l_vr', value: 'VR', layer: 'equipment', description: '体験の機器', createdAt: 1 };
const KIRIN: AddedLabel = { id: 'l_kirin', value: 'キリン', layer: 'domain', domain: 'zoo', createdAt: 2 };
const VR_AGAIN: AddedLabel = { id: 'l_vr2', value: 'ｖｒ', layer: 'audience', createdAt: 3 };
const TOILET: AddedLabel = { id: 'l_toilet', value: 'トイレ', layer: 'audience', createdAt: 4 };

/** ラベルだけが違うスポットを作る。 */
function makeSpots(...labelLists: string[][]): Spot[] {
  return labelLists.map((labels, index) => ({
    id: `s${index}`,
    areaId: 'a1',
    name: `スポット${index}`,
    labels,
    description: '',
    position: { x: 0.5, y: 0.5 },
    createdAt: index,
  }));
}

// 「VR」は、書き方の違いをまとめて 2 か所（1 つ目のスポットには 2 つの書き方が付いている）
const spots = makeSpots(['VR', 'ＶＲ'], ['ｖｒ', 'トイレ'], ['静か']);
const labelCatalog = { items: [VR, KIRIN, VR_AGAIN, TOILET], updatedAt: 0 };

const fetchMock = vi.fn();
let logs: Array<Record<string, unknown>>;

// ログの出力先と通信を差し替える。通信は、何も指定しなければ成功する
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    logs.push(JSON.parse(String(chunk)));
    return true;
  });
  refresh.mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ json: async () => ({ success: true }) });
  vi.stubGlobal('fetch', fetchMock);
});

// 描画と、差し込んだ保存先を片付ける
afterEach(() => {
  cleanup();
  __setRepositoriesForTest(null);
});

/** 保存先を差し込む。 */
function useRepos(seed: MemorySeed) {
  const repos = createMemoryRepositories(seed);
  __setRepositoriesForTest(repos);
  return repos;
}

/** 画面を描く。 */
async function renderPage(searchParams: Record<string, string | string[]> = {}) {
  render(await LabelsPage({ searchParams: Promise.resolve(searchParams) }));
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const rowOf = (name: string) => button(`「${name}」を消す`).closest('li') as HTMLElement;

/** ボタンを押して、続く通信と再描画まで終わらせる。 */
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

/** n 回目（0 から）の通信の、送り先・方法・本文。 */
function requestAt(index: number) {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  return { url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) };
}

describe('loadLabelsView', () => {
  it('足した分を 3 つに分け、付いているスポットの数を、書き方の違いをまとめて数える', async () => {
    useRepos({ spots, labelCatalog });
    const view = await loadLabelsView();
    expect(view).toEqual({
      catalogFailed: false,
      invalidCount: 0,
      // コードに入った「トイレ」は数えない
      addedCount: 3,
      spotCountsFailed: false,
      added: [
        // 先に足した方を消しても、同じ語のもう 1 個が定番になる
        { label: VR, spotCount: 2, staysInCatalog: true },
        { label: KIRIN, spotCount: 0, staysInCatalog: false },
      ],
      duplicated: [{ label: VR_AGAIN, spotCount: 2, staysInCatalog: true }],
      inCode: [{ label: TOILET, spotCount: 1, staysInCatalog: true }],
    });
    expect(logs).toEqual([]);
  });

  it('文書が無ければ、足した分は 0 個', async () => {
    useRepos({});
    expect(await loadLabelsView()).toMatchObject({ catalogFailed: false, invalidCount: 0, addedCount: 0, added: [] });
  });

  it.each<[string, unknown, string]>([
    ['Error', new Error('firestore down'), 'firestore down'],
    ['Error 以外', 'plain failure', 'plain failure'],
  ])('足した分だけが読めないとき（%s）は、失敗と分かる値を返し、error のログを 1 回出す', async (_name, thrown, error) => {
    vi.spyOn(useRepos({ spots }).labelCatalog, 'get').mockRejectedValue(thrown);
    expect(await loadLabelsView()).toMatchObject({ catalogFailed: true, spotCountsFailed: false, added: [] });
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.label_catalog.read_failed', severity: 'ERROR', error }),
    ]);
  });

  it('保存されている一覧が配列でないときも、0 個ではなく失敗にする', async () => {
    useRepos({ labelCatalog: { items: 'broken' } });
    expect(await loadLabelsView()).toMatchObject({ catalogFailed: true });
    expect(logs).toEqual([expect.objectContaining({ event: 'admin.label_catalog.read_failed' })]);
  });

  it('スポットだけが読めないときは、一覧を返し、数は不明（null）にする', async () => {
    vi.spyOn(useRepos({ labelCatalog }).spots, 'list').mockRejectedValue(new Error('spots down'));
    const view = await loadLabelsView();
    expect(view).toMatchObject({ catalogFailed: false, spotCountsFailed: true });
    expect(view.added.map((entry) => entry.spotCount)).toEqual([null, null]);
    expect(logs).toEqual([
      expect.objectContaining({ event: 'admin.label_catalog.spots_read_failed', severity: 'ERROR', error: 'spots down' }),
    ]);
  });
});

describe('定番のラベルの画面の一覧', () => {
  it('もとからある分は見るだけで、足した分には数と「直す」「消す」が付く', async () => {
    useRepos({ spots, labelCatalog });
    await renderPage();

    const row = within(rowOf('VR'));
    expect(row.getByText('スポット 2 か所')).toBeTruthy();
    expect(row.getByText('体験の機器')).toBeTruthy();
    expect(button('「VR」を直す').disabled).toBe(false);
    expect(within(rowOf('キリン')).getByText('動物園')).toBeTruthy();
    expect(screen.getByText(/足した分は 3 個です（100 個まで）/)).toBeTruthy();

    // もとからある「ATM」は出ているが、操作のボタンは無い
    expect(screen.getByText('ATM')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ATM/ })).toBeNull();
  });

  it('「コードに入った分」は消すだけ、同じ語の分は直すことも消すこともできる', async () => {
    useRepos({ spots, labelCatalog });
    await renderPage();

    const inCode = within(screen.getByRole('heading', { name: 'コードに入った分' }).closest('section') as HTMLElement);
    expect(inCode.getByText(/コードから外すと、この内容で戻ります/)).toBeTruthy();
    expect(inCode.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['「トイレ」を消す']);
    // 戻る内容が分かるように、保存しているタブも出す
    expect(inCode.getByText('対象者')).toBeTruthy();

    const duplicated = screen.getByRole('heading', { name: '先に足した分と同じ語' }).closest('section') as HTMLElement;
    expect(within(duplicated).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      '「ｖｒ」を直す',
      '「ｖｒ」を消す',
    ]);
  });

  it('当てはまるものが無ければ、2 つの枠は出さない', async () => {
    useRepos({ labelCatalog: { items: [VR], updatedAt: 0 } });
    await renderPage();
    expect(screen.queryByRole('heading', { name: 'コードに入った分' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '先に足した分と同じ語' })).toBeNull();
  });
});

describe('定番のラベルの画面で、変更できないとき', () => {
  it('足した分だけが読めないときは、失敗を知らせ、「足す」を押せない。もとからある分は出す', async () => {
    vi.spyOn(useRepos({ spots, labelCatalog }).labelCatalog, 'get').mockRejectedValue(new Error('firestore down'));
    await renderPage();
    expect(screen.getByText(/足した定番を読めませんでした/)).toBeTruthy();
    expect(button('足す').disabled).toBe(true);
    expect(screen.getByText('トイレ')).toBeTruthy();
    // 「直す」「消す」は 1 つも出ない。個数も、0 個と取り違えないように出さない
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/足した分は/)).toBeNull();
    // ボタンを通らずに送信されても（Enter など）、通信しない
    await act(async () => {
      fireEvent.submit(button('足す').closest('form') as HTMLFormElement);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('読めない項目があるときは、個数を知らせ、残りの一覧は出すが、どのボタンも押せない', async () => {
    useRepos({ spots, labelCatalog: { items: [VR, { id: 'broken' }, TOILET, 'broken', VR_AGAIN], updatedAt: 0 } });
    await renderPage();
    expect(screen.getByText('読めない項目が 2 個あります。直るまで変更できません')).toBeTruthy();
    const buttons = screen.getAllByRole<HTMLButtonElement>('button');
    // 足す・VR の直すと消す・トイレの消す・ｖｒの直すと消す
    expect(buttons).toHaveLength(6);
    expect(buttons.filter((b) => !b.disabled)).toEqual([]);
  });

  it('スポットだけが読めないときは、「消す」だけを押せない', async () => {
    vi.spyOn(useRepos({ labelCatalog }).spots, 'list').mockRejectedValue(new Error('spots down'));
    await renderPage();
    expect(screen.getByText(/付いている数が分かりません/)).toBeTruthy();
    expect(within(rowOf('VR')).getByText('スポットの数は不明')).toBeTruthy();
    expect(button('「VR」を消す').disabled).toBe(true);
    expect(button('「VR」を直す').disabled).toBe(false);
    expect(button('足す').disabled).toBe(false);
  });
});

describe('定番のラベルを足す', () => {
  const nameInput = () => screen.getByRole<HTMLInputElement>('textbox', { name: /^名前/ });

  it('注意書きを出し、入力欄は見出しの名前と上限の文字数を持つ', async () => {
    useRepos({});
    await renderPage();
    expect(screen.getByText(/足しただけではチャットの答えは変わりません。スポットに付けてください/)).toBeTruthy();
    expect(screen.getByText(/料金や時間はラベルにしないでください/)).toBeTruthy();
    expect(nameInput().maxLength).toBe(MAX_LABEL_CHARS);
    expect(nameInput().value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '説明（任意）' }).maxLength).toBe(
      MAX_LABEL_DESCRIPTION_CHARS,
    );
    // 施設タイプは、施設タイプ別を選んだときだけ出る
    expect(screen.queryByRole('combobox', { name: '施設タイプ' })).toBeNull();
  });

  it('渡された名前が入った状態で開き、タブは選ばれていない', async () => {
    useRepos({});
    await renderPage({ name: '夜の写真映え' });
    expect(nameInput().value).toBe('夜の写真映え');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'タブ' }).value).toBe('');
  });

  it('名前が 2 つ以上渡されたら、使わない', async () => {
    useRepos({});
    await renderPage({ name: ['あ', 'い'] });
    expect(nameInput().value).toBe('');
  });

  it('足したら、入力を空に戻し、一覧を読み直す', async () => {
    useRepos({});
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'キリン' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'タブ' }), { target: { value: 'domain' } });
    fireEvent.change(screen.getByRole('combobox', { name: '施設タイプ' }), { target: { value: 'zoo' } });
    fireEvent.change(screen.getByRole('textbox', { name: '説明（任意）' }), { target: { value: '首が長い' } });
    await click(button('足す'));

    expect(requestAt(0)).toEqual({
      url: '/api/admin/label-catalog',
      method: 'POST',
      body: { value: 'キリン', layer: 'domain', domain: 'zoo', description: '首が長い' },
    });
    expect(screen.getByRole('status').textContent).toContain('「キリン」を足しました');
    expect(nameInput().value).toBe('');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'タブ' }).value).toBe('');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('施設タイプを選んだ後に別のタブへ変えたら、施設タイプは送らない', async () => {
    useRepos({});
    await renderPage({ name: 'VR' });
    fireEvent.change(screen.getByRole('combobox', { name: 'タブ' }), { target: { value: 'domain' } });
    fireEvent.change(screen.getByRole('combobox', { name: '施設タイプ' }), { target: { value: 'zoo' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'タブ' }), { target: { value: 'equipment' } });
    await click(button('足す'));
    expect(requestAt(0).body).toEqual({ value: 'VR', layer: 'equipment', description: '' });
  });

  it('断られたら、理由を出し、入力した内容を残す', async () => {
    useRepos({});
    fetchMock.mockResolvedValue({ json: async () => ({ success: false, error: '「ATM」は、すでに定番にあります' }) });
    await renderPage({ name: 'ＡＴＭ' });
    await click(button('足す'));
    expect(screen.getByRole('alert').textContent).toBe('「ATM」は、すでに定番にあります');
    expect(nameInput().value).toBe('ＡＴＭ');
    expect(screen.queryByRole('status')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    // もう一度送れる
    expect(button('足す').disabled).toBe(false);
  });

  it('理由の無い失敗と、応答を受け取れないときも、失敗を知らせる', async () => {
    useRepos({});
    await renderPage({ name: 'VR' });
    fetchMock.mockResolvedValue({ json: async () => ({ success: false }) });
    await click(button('足す'));
    expect(screen.getByRole('alert').textContent).toBe('変更に失敗しました');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await click(button('足す'));
    expect(screen.getByRole('alert').textContent).toContain('変更できたか分かりません');
  });

  it('送っている間は押せない', async () => {
    useRepos({});
    let respond: (value: unknown) => void = () => {};
    fetchMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    await renderPage({ name: 'VR' });
    await click(button('足す'));
    expect(button('足す').disabled).toBe(true);
    await act(async () => respond({ json: async () => ({ success: true }) }));
    expect(button('足す').disabled).toBe(false);
  });
});

describe('足したラベルを直す・消す', () => {
  beforeEach(async () => {
    useRepos({ spots, labelCatalog });
    await renderPage();
  });

  it('直すと、変えた項目だけを送り、フォームを閉じて一覧を読み直す', async () => {
    await click(button('「VR」を直す'));
    const row = within(rowOf('VR'));
    expect(row.getByRole<HTMLInputElement>('textbox', { name: '説明（任意）' }).value).toBe('体験の機器');
    fireEvent.change(row.getByRole('combobox', { name: 'タブ' }), { target: { value: 'atmosphere' } });
    await click(row.getByRole('button', { name: '変更を保存' }));
    expect(requestAt(0)).toEqual({
      url: '/api/admin/label-catalog/l_vr',
      method: 'PATCH',
      body: { layer: 'atmosphere' },
    });
    expect(row.queryByRole('button', { name: '変更を保存' })).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('何も変えずに保存したら、送らずに閉じる', async () => {
    await click(button('「キリン」を直す'));
    const row = within(rowOf('キリン'));
    expect(row.getByRole<HTMLSelectElement>('combobox', { name: '施設タイプ' }).value).toBe('zoo');
    await click(row.getByRole('button', { name: '変更を保存' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row.queryByRole('button', { name: '変更を保存' })).toBeNull();
  });

  it('直すのに失敗したら、入力と理由を残す。キャンセルすると両方消える', async () => {
    fetchMock.mockResolvedValue({ json: async () => ({ success: false, error: '保存できませんでした' }) });
    await click(button('「VR」を直す'));
    const row = within(rowOf('VR'));
    const description = row.getByRole<HTMLInputElement>('textbox', { name: '説明（任意）' });
    fireEvent.change(description, { target: { value: '書きかけ' } });
    await click(row.getByRole('button', { name: '変更を保存' }));
    expect(row.getByRole('alert').textContent).toBe('保存できませんでした');
    expect(description.value).toBe('書きかけ');

    await click(row.getByRole('button', { name: 'キャンセル' }));
    expect(row.queryByRole('alert')).toBeNull();
    expect(row.queryByRole('textbox')).toBeNull();
  });

  it('消すときは、付いている数を見せて確かめ、やめたら何も送らない', async () => {
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmMock);
    await click(button('「VR」を消す'));
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('2 か所のスポットに付いています'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('確かめたら消し、一覧を読み直す。コードに入った分も消せる', async () => {
    vi.stubGlobal('confirm', () => true);
    await click(button('「トイレ」を消す'));
    expect(requestAt(0)).toEqual({
      url: '/api/admin/label-catalog/l_toilet',
      method: 'DELETE',
      body: undefined,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('消すのに失敗した後で「直す」を開くと、前の失敗の文は消える', async () => {
    vi.stubGlobal('confirm', () => true);
    fetchMock.mockResolvedValue({ json: async () => ({ success: false, error: '保存できませんでした' }) });
    await click(button('「VR」を消す'));
    expect(within(rowOf('VR')).getByRole('alert')).toBeTruthy();
    await click(button('「VR」を直す'));
    expect(within(rowOf('VR')).getByRole('button', { name: '変更を保存' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('消すのに失敗したら、その行に理由を出す', async () => {
    vi.stubGlobal('confirm', () => true);
    fetchMock.mockResolvedValue({ json: async () => ({ success: false, error: 'そのラベルは見つかりません' }) });
    await click(button('「キリン」を消す'));
    expect(within(rowOf('キリン')).getByRole('alert').textContent).toBe('そのラベルは見つかりません');
    expect(refresh).not.toHaveBeenCalled();
  });
});

// 変更中の状態は、フォームとすべての行で共有する
describe('変更が始まってから、一覧の読み直しが終わるまで', () => {
  const pageElement = () => LabelsPage({ searchParams: Promise.resolve({}) });
  const enabledButtons = () =>
    screen
      .getAllByRole<HTMLButtonElement>('button')
      .filter((b) => !b.disabled)
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);

  /** 通信の応答を、試験の側で決めた時に返す。 */
  function deferFetch() {
    let resolve: (value: unknown) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    return (body: unknown) => act(async () => resolve({ json: async () => body }));
  }

  /**
   * 画面を描き、読み直しを、本物のルーターと同じ「新しい画面が届くまで前の画面を出し続ける」動きにする。
   * 返り値を呼ぶと、そのときの保存先の内容で作った画面が届く。
   */
  async function renderWithSlowRefresh() {
    let arrive: () => void = () => {};
    let arrived = true;
    let waiting: Promise<void> | null = null;
    let next = await pageElement();
    // 届くまでの間、描画を待たせる
    function Gate() {
      if (!arrived) throw waiting;
      return null;
    }
    function Host() {
      const [page, setPage] = useState<{ load: () => ReactElement }>({ load: () => next });
      refresh.mockImplementation(() => {
        arrived = false;
        waiting = new Promise((done) => (arrive = done));
        setPage({ load: () => next });
      });
      return createElement(Suspense, null, createElement(Fragment, null, createElement(Gate), page.load()));
    }
    render(createElement(Host));
    return async () => {
      next = await pageElement();
      await act(async () => {
        arrived = true;
        arrive();
      });
    };
  }

  it('同じ語の 1 つ目を消したら、読み直しが終わるまで、2 つ目もほかのボタンも押せない', async () => {
    const repos = useRepos({ spots, labelCatalog });
    const finishRefresh = await renderWithSlowRefresh();
    const confirmMock = vi.fn((_message: string) => true);
    vi.stubGlobal('confirm', confirmMock);
    expect(enabledButtons()).toHaveLength(8);

    // 送信中
    const respond = deferFetch();
    await click(button('「VR」を消す'));
    expect(enabledButtons()).toEqual([]);

    // 送信は成功したが、読み直しがまだ。前の一覧が出ていて、2 つ目を押しても確かめの文も出ない
    await repos.labelCatalog.transact(() => ({
      write: { items: [KIRIN, VR_AGAIN, TOILET], updatedAt: 1 },
      result: null,
    }));
    await respond({ success: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(button('「VR」を消す')).toBeTruthy();
    expect(enabledButtons()).toEqual([]);
    await click(button('「ｖｒ」を消す'));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 読み直しが終わると押せる。残った 1 つの確かめの文は、「自由」の印が付くという内容に変わっている
    await finishRefresh();
    expect(screen.queryByRole('button', { name: '「VR」を消す' })).toBeNull();
    expect(enabledButtons()).toHaveLength(6);
    await click(button('「ｖｒ」を消す'));
    expect(confirmMock).toHaveBeenLastCalledWith(expect.stringContaining('「自由」の印が付きます'));
  });

  it('足している間は、行のボタンを押せない。失敗したら押せるように戻り、文はフォームにだけ出る', async () => {
    useRepos({ spots, labelCatalog });
    await renderPage();
    const respond = deferFetch();
    await click(button('足す'));
    expect(enabledButtons()).toEqual([]);
    await respond({ success: false, error: '名前を入力してください' });
    expect(enabledButtons()).toHaveLength(8);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(button('足す').closest('form')?.contains(screen.getByRole('alert'))).toBe(true);
  });

  it('ほかの行の変更中も、入力中の欄は使える。送ることだけができない', async () => {
    useRepos({ spots, labelCatalog });
    await renderPage();
    vi.stubGlobal('confirm', () => true);
    await click(button('「キリン」を直す'));
    const description = within(rowOf('キリン')).getByRole<HTMLInputElement>('textbox', { name: '説明（任意）' });
    fireEvent.change(description, { target: { value: '首が長い' } });

    const respond = deferFetch();
    await click(button('「VR」を消す'));
    expect(description.disabled).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: /^名前/ }).disabled).toBe(false);
    // Enter などでボタンを通らずに送信しても、通信しない
    await act(async () => {
      fireEvent.submit(description.closest('form') as HTMLFormElement);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 終われば、書きかけの内容をそのまま送れる
    await respond({ success: true });
    await click(button('変更を保存'));
    expect(requestAt(1)).toMatchObject({ method: 'PATCH', body: { description: '首が長い' } });
  });

  it('状態を共有する部品の外で使うと、気づけるように失敗する', () => {
    const Outside = () => createElement('p', null, String(useLabelRequestState().busy));
    expect(() => renderToStaticMarkup(createElement(Outside))).toThrow('LabelRequestProvider の中で使ってください');
  });
});
