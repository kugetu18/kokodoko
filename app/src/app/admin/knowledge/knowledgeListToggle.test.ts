// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeDoc } from '@/lib/types';
import KnowledgeList from './KnowledgeList';

const doc: KnowledgeDoc = {
  id: 'doc-1',
  title: '営業時間',
  gcsPath: 'knowledge/_global/doc-1.txt',
  areaId: '_global',
  syncStatus: 'synced',
  createdAt: 0,
};

/** 偽の API の応答。 */
function reply(body: unknown) {
  return { json: async () => body };
}

const fetchMock = vi.fn();

// 何も指定しなければ、本文の取得に成功する
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(reply({ success: true, content: '保存済みの本文' }));
  vi.stubGlobal('fetch', fetchMock);
});

// 前の試験の描画を片付ける
afterEach(() => {
  cleanup();
});

/** 一覧を描いて、行を開閉するタイトルのボタンを返す。 */
function mount() {
  render(createElement(KnowledgeList, { initialDocs: [doc] }));
  return screen.getByRole('button', { name: /営業時間/ });
}

/** ボタンを押して、続く通信と再描画まで終わらせる。 */
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

/** 応答を返すタイミングを、試験の側で決められる通信にする。 */
function deferNextFetch() {
  let resolve: (value: unknown) => void = () => {};
  fetchMock.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  return async (body: unknown) => {
    await act(async () => {
      resolve(reply(body));
    });
  };
}

describe('ナレッジ一覧の行の開閉', () => {
  // 1 回押すだけで行が開き、取得した本文が見える
  it('タイトルを 1 回押すと開いて本文が表示される', async () => {
    const toggle = mount();
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('保存済みの本文')).toBeTruthy();
  });

  // 本文が届くまでの間も行は開いていて、読み込み中と分かる
  it('本文の取得中は開いたまま読み込み中を表示する', async () => {
    const respond = deferNextFetch();
    const toggle = mount();
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('本文を読み込み中…')).toBeTruthy();

    await respond({ success: true, content: '保存済みの本文' });
    expect(screen.queryByText('本文を読み込み中…')).toBeNull();
    expect(screen.getByText('保存済みの本文')).toBeTruthy();
  });

  // 取得中に閉じた行は、本文が届いても勝手に開かない。次に開くと取得済みの本文が出る
  it('取得中に閉じると、応答のあとも閉じたまま', async () => {
    const respond = deferNextFetch();
    const toggle = mount();
    await click(toggle);
    await click(toggle);
    await respond({ success: true, content: '保存済みの本文' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await click(toggle);
    expect(screen.getByText('保存済みの本文')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // 取得に失敗しても行は開き、理由が見える
  it('本文の取得に失敗すると、開いた行に理由を表示する', async () => {
    fetchMock.mockResolvedValueOnce(reply({ success: false, error: '本文がありません' }));
    const toggle = mount();
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('本文がありません')).toBeTruthy();
  });
});

// 行の状態を書き換えるほかの操作（編集の開始・取り消し・保存）
describe('ナレッジ一覧の行の編集', () => {
  /** 行を開いて編集フォームを出し、本文の入力欄を返す。 */
  async function openEdit() {
    const toggle = mount();
    await click(toggle);
    await click(screen.getByRole('button', { name: '編集' }));
    return { toggle, content: screen.getByRole('textbox', { name: '本文' }) };
  }

  // 取り消すと、書きかけを捨てて本文の表示に戻る
  it('キャンセルすると、開いたまま元の本文に戻る', async () => {
    const { toggle, content } = await openEdit();
    fireEvent.change(content, { target: { value: '書きかけ' } });
    await click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('保存済みの本文')).toBeTruthy();
  });

  // 保存できたら、行は開いたままで新しい本文を表示する
  it('保存に成功すると、開いたまま新しい本文を表示する', async () => {
    const { toggle, content } = await openEdit();
    fireEvent.change(content, { target: { value: '直した本文' } });
    fetchMock.mockResolvedValueOnce(reply({ success: true, doc, content: '直した本文' }));
    await click(screen.getByRole('button', { name: '変更を保存' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('直した本文')).toBeTruthy();
  });

  // 保存できなければ、書いた内容を残して、もう一度保存できる
  it('保存に失敗すると、入力内容を残して理由を表示する', async () => {
    const { content } = await openEdit();
    fireEvent.change(content, { target: { value: '直した本文' } });
    fetchMock.mockResolvedValueOnce(reply({ success: false, error: '保存できません' }));
    await click(screen.getByRole('button', { name: '変更を保存' }));
    expect(screen.getByText('保存できません')).toBeTruthy();
    expect((content as HTMLTextAreaElement).value).toBe('直した本文');
    expect((content as HTMLTextAreaElement).disabled).toBe(false);
  });

  // 保存の通信中に閉じた行は、失敗の応答が届いても勝手に開かない
  it('保存中に閉じると、応答のあとも閉じたまま', async () => {
    const { toggle } = await openEdit();
    const respond = deferNextFetch();
    await click(screen.getByRole('button', { name: '変更を保存' }));
    await click(toggle);
    await respond({ success: false, error: '保存できません' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});
