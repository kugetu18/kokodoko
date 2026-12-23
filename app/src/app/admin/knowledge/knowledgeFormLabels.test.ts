// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeDoc } from '@/lib/types';
import KnowledgeForm from './KnowledgeForm';
import KnowledgeList from './KnowledgeList';

// 登録フォームは登録後の再描画にルーターを使うので、画面の外では偽物に差し替える
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

// 編集フォームを同時に開くための 2 件
const docs: KnowledgeDoc[] = ['doc-1', 'doc-2'].map((id) => ({
  id,
  title: `題名 ${id}`,
  gcsPath: `knowledge/_global/${id}.txt`,
  areaId: '_global',
  syncStatus: 'synced',
  createdAt: 0,
}));

// 行を開くと本文を取りに行くので、URL の末尾の ID に応じた本文を返す
beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string) => ({
    json: async () => ({ success: true, content: `本文 ${url.split('/').pop()}` }),
  }));
});

// 前の試験の描画が残ると、同じ名前の入力欄が複数見つかるので片付ける
afterEach(() => {
  cleanup();
});

/** 行を開いて本文を読み込み、編集フォームを表示する。 */
async function openEditForm(row: HTMLElement) {
  const toggle = within(row).getByRole('button', { name: /題名/ });
  // 本文の取得まで終わらせる
  await act(async () => {
    fireEvent.click(toggle);
  });
  fireEvent.click(within(row).getByRole('button', { name: '編集' }));
}

/** 見出しの文字だけを名前に持つ入力欄を 2 つ取り出し、属性を確かめる。 */
function expectLabelledFields(container: HTMLElement) {
  const title = within(container).getByRole('textbox', { name: 'タイトル' });
  const content = within(container).getByRole('textbox', { name: '本文' });
  // 必須であることは aria-required で伝え、ブラウザー標準の入力チェックと URL への送信は増やさない
  for (const field of [title, content]) {
    expect(field.getAttribute('aria-required')).toBe('true');
    expect(field.hasAttribute('required')).toBe(false);
    expect(field.hasAttribute('name')).toBe(false);
  }
  // 見出しは、必須の印を含めて見た目が変わらない
  const labels = [...container.querySelectorAll('label')];
  expect(labels.map((label) => label.textContent)).toEqual(['タイトル *', '本文 *']);
  // 名前は見出しから付ける（見出しを押すと入力欄に移れる）。入力欄へ直接書いた名前では代わりにしない
  [title, content].forEach((field, index) => {
    expect(field.id).not.toBe('');
    expect(labels[index].htmlFor).toBe(field.id);
    expect(field.hasAttribute('aria-label')).toBe(false);
    expect(field.hasAttribute('aria-labelledby')).toBe(false);
  });
  return { title, content };
}

/** 画面内の id に重なりが無いことを確かめる。 */
function expectUniqueIds(expectedCount: number) {
  const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
  expect(ids).toHaveLength(expectedCount);
  expect(new Set(ids).size).toBe(expectedCount);
}

describe('ナレッジのフォームの見出しと入力欄', () => {
  // 登録フォームは、見出しの文字で入力欄を取り出せる
  it('登録フォームの入力欄は「タイトル」「本文」という名前を持つ', () => {
    const { container } = render(createElement(KnowledgeForm, { areaId: '_global' }));
    const { title, content } = expectLabelledFields(container);
    // 2 つの入力欄は別々の id を持つ
    expect(title.id).not.toBe(content.id);
    expectUniqueIds(2);
  });

  // 登録フォームと、2 行の編集フォームを同時に出しても、結び付きが混ざらない
  it('編集フォームを 2 行同時に開いても、id が重ならず、各行の見出しはその行の入力欄を指す', async () => {
    render(
      createElement(
        'div',
        null,
        createElement(KnowledgeForm, { areaId: '_global' }),
        createElement(KnowledgeList, { initialDocs: docs }),
      ),
    );
    const rows = screen.getAllByRole('listitem');
    for (const row of rows) await openEditForm(row);

    // 各行の名前で取り出した入力欄には、その行の値が入っている
    rows.forEach((row, index) => {
      const { title, content } = expectLabelledFields(row);
      expect((title as HTMLInputElement).value).toBe(`題名 ${docs[index].id}`);
      expect((content as HTMLTextAreaElement).value).toBe(`本文 ${docs[index].id}`);
    });
    // 登録フォームと 2 行で、入力欄は 6 つ
    expectUniqueIds(6);
  });
});
