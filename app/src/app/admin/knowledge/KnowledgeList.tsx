'use client';

/**
 * ナレッジ一覧（クライアントコンポーネント）。
 * - 初期データ（initialDocs）は Server Component から渡される
 * - タイトルクリックでアコーディオン展開し、本文を lazy load して表示
 * - 展開時に「編集」ボタンで title / content をフォーム編集 → PATCH で更新
 *   （更新時は本文の上書き + 索引の更新。反映待ちの実装では syncStatus が pending に戻る）
 * - 削除ボタンで /api/knowledge/[id] DELETE を呼び、行を即時除去
 * - 「再読み込み」ボタンで /api/knowledge GET を呼び直し、syncStatus を再取得（pending は索引への反映を確認して昇格）
 */

import { useId, useState } from 'react';
import type { KnowledgeDoc } from '@/lib/types';
import { formatCreatedAt } from './knowledgeDisplay';

function formatStatus(s: KnowledgeDoc['syncStatus']): string {
  if (s === 'pending') return '反映待ち';
  if (s === 'synced') return 'チャットで利用可能';
  return '反映に失敗';
}

/** 保存済みの旧 syncError を中立な文言で表示するための対応表（保存データは書き換えない）。 */
const LEGACY_SYNC_ERRORS: Record<string, string> = {
  'GCS source file missing': '本文ファイルが見つかりません',
};

function formatSyncError(e: string): string {
  return LEGACY_SYNC_ERRORS[e] ?? e;
}

function statusClass(s: KnowledgeDoc['syncStatus']): string {
  if (s === 'failed') return 'text-red-700';
  if (s === 'pending') return 'text-amber-700';
  return 'text-green-700';
}

interface Props {
  initialDocs: KnowledgeDoc[];
  // 「再読み込み」で再取得する際に GET /api/knowledge?areaId=... の絞り込みに使う。
  // 全エリア共通のナレッジ画面では GLOBAL_AREA_ID、エリア画面では当該 areaId、未指定（管理 TOP 等）は undefined。
  areaId?: string;
}

interface RowState {
  expanded: boolean;
  loadingContent: boolean;
  content: string | null;
  contentError: string | null;
  editing: boolean;
  editTitle: string;
  editContent: string;
  saving: boolean;
}

const EMPTY_ROW_STATE: RowState = {
  expanded: false,
  loadingContent: false,
  content: null,
  contentError: null,
  editing: false,
  editTitle: '',
  editContent: '',
  saving: false,
};

export default function KnowledgeList({ initialDocs, areaId }: Props) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>(initialDocs);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 編集フォームの見出しと入力欄を結び付ける id の接頭辞。
  const idPrefix = useId();

  function getRow(id: string): RowState {
    return rows[id] ?? EMPTY_ROW_STATE;
  }
  function patchRow(id: string, patch: Partial<RowState>) {
    // 続けて呼んだり通信のあとに呼んだりするので、描画時点の値ではなく直前の状態に重ねる。
    setRows((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY_ROW_STATE), ...patch } }));
  }

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      const url = areaId
        ? `/api/knowledge?areaId=${encodeURIComponent(areaId)}`
        : '/api/knowledge';
      const res = await fetch(url, { cache: 'no-store' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '取得に失敗しました');
      setDocs(data.docs as KnowledgeDoc[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '取得に失敗しました');
    } finally {
      setRefreshing(false);
    }
  }

  async function toggleExpand(doc: KnowledgeDoc) {
    const row = getRow(doc.id);
    if (row.expanded) {
      patchRow(doc.id, { expanded: false, editing: false });
      return;
    }
    // 展開 + 本文未取得なら lazy load
    patchRow(doc.id, { expanded: true });
    if (row.content !== null) return;

    patchRow(doc.id, { loadingContent: true, contentError: null });
    try {
      const res = await fetch(`/api/knowledge/${doc.id}`, { cache: 'no-store' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '本文取得に失敗しました');
      patchRow(doc.id, { content: data.content as string, loadingContent: false });
    } catch (e) {
      patchRow(doc.id, {
        loadingContent: false,
        contentError: e instanceof Error ? e.message : '本文取得に失敗しました',
      });
    }
  }

  function startEdit(doc: KnowledgeDoc) {
    const row = getRow(doc.id);
    if (row.content === null) return; // 本文未取得時はガード
    patchRow(doc.id, {
      editing: true,
      editTitle: doc.title,
      editContent: row.content,
    });
  }

  function cancelEdit(doc: KnowledgeDoc) {
    patchRow(doc.id, { editing: false });
  }

  async function saveEdit(doc: KnowledgeDoc) {
    const row = getRow(doc.id);
    const title = row.editTitle.trim();
    const content = row.editContent.trim();
    if (!title || !content) {
      patchRow(doc.id, { contentError: 'タイトルと本文は必須です' });
      return;
    }
    patchRow(doc.id, { saving: true, contentError: null });
    try {
      const res = await fetch(`/api/knowledge/${doc.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '更新に失敗しました');
      // 一覧と本文をサーバー応答に揃える
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? (data.doc as KnowledgeDoc) : d)));
      patchRow(doc.id, {
        editing: false,
        saving: false,
        content: data.content as string,
      });
    } catch (e) {
      patchRow(doc.id, {
        saving: false,
        contentError: e instanceof Error ? e.message : '更新に失敗しました',
      });
    }
  }

  async function handleDelete(doc: KnowledgeDoc) {
    if (!confirm(`「${doc.title}」を削除しますか？\nチャットでも使われなくなります。`)) {
      return;
    }
    setBusyId(doc.id);
    setError(null);
    try {
      const res = await fetch(`/api/knowledge/${doc.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '削除に失敗しました');
      setDocs((prev) => prev.filter((d) => d.id !== doc.id));
      setRows((prev) => {
        const { [doc.id]: _removed, ...rest } = prev;
        return rest;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : '削除に失敗しました');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold">登録済み（{docs.length} 件）</h2>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="text-xs px-2 py-1 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {refreshing ? '読み込み中…' : '再読み込み'}
        </button>
      </div>

      {error && (
        <div className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}

      {docs.length === 0 ? (
        <p className="text-sm text-gray-500">まだありません。</p>
      ) : (
        <ul className="border border-gray-200 rounded-md divide-y">
          {docs.map((d) => {
            const row = getRow(d.id);
            // 編集フォームは複数の行で同時に開けるので、id に行の ID を含めて重ならないようにする。
            const titleId = `${idPrefix}-${d.id}-title`;
            const contentId = `${idPrefix}-${d.id}-content`;
            return (
              <li key={d.id} className="px-4 py-3">
                <div className="flex justify-between items-baseline gap-2">
                  <button
                    type="button"
                    onClick={() => toggleExpand(d)}
                    className="font-medium truncate text-left flex-1 hover:text-blue-700 hover:underline"
                    aria-expanded={row.expanded}
                  >
                    <span className="text-gray-400 mr-1 inline-block w-3 text-xs">
                      {row.expanded ? '▼' : '▶'}
                    </span>
                    {d.title}
                  </button>
                  <div className="flex items-center gap-3 whitespace-nowrap">
                    <span className={`text-xs ${statusClass(d.syncStatus)}`}>
                      {formatStatus(d.syncStatus)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDelete(d)}
                      disabled={busyId === d.id}
                      className="text-xs text-red-600 hover:underline disabled:opacity-50"
                    >
                      {busyId === d.id ? '削除中…' : '削除'}
                    </button>
                  </div>
                </div>
                <div className="text-xs text-gray-500 mt-1">
                  <span title={d.gcsPath}>{formatCreatedAt(d.createdAt)}</span>
                </div>
                {d.syncStatus === 'pending' && (
                  <div className="text-xs text-amber-700 mt-1">
                    ※ チャットで使われるまで数分かかることがあります。内容を直したときは、それまで前の内容で答えることがあります。
                  </div>
                )}
                {d.syncError && (
                  <div className="text-xs text-red-600 mt-1">エラー: {formatSyncError(d.syncError)}</div>
                )}

                {row.expanded && (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    {row.loadingContent && (
                      <p className="text-xs text-gray-500">本文を読み込み中…</p>
                    )}
                    {row.contentError && (
                      <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2 mb-2">
                        {row.contentError}
                      </div>
                    )}
                    {!row.loadingContent && row.content !== null && !row.editing && (
                      <>
                        <pre className="whitespace-pre-wrap text-sm text-gray-800 bg-gray-50 border border-gray-200 rounded-md p-3 max-h-64 overflow-auto">
                          {row.content}
                        </pre>
                        <div className="mt-2 text-right">
                          <button
                            type="button"
                            onClick={() => startEdit(d)}
                            className="text-xs text-blue-600 hover:underline"
                          >
                            編集
                          </button>
                        </div>
                      </>
                    )}
                    {row.editing && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void saveEdit(d);
                        }}
                        className="space-y-2"
                      >
                        <div>
                          {/* 必須の印は見た目だけに残し、読み上げには aria-required で伝える */}
                          <label htmlFor={titleId} className="block text-xs text-gray-600 mb-0.5">
                            タイトル <span aria-hidden="true">*</span>
                          </label>
                          <input
                            id={titleId}
                            aria-required="true"
                            className="w-full border border-gray-300 rounded-md px-2 py-1 text-sm"
                            value={row.editTitle}
                            onChange={(e) => patchRow(d.id, { editTitle: e.target.value })}
                            disabled={row.saving}
                          />
                        </div>
                        <div>
                          <label htmlFor={contentId} className="block text-xs text-gray-600 mb-0.5">
                            本文 <span aria-hidden="true">*</span>
                          </label>
                          <textarea
                            id={contentId}
                            aria-required="true"
                            className="w-full border border-gray-300 rounded-md px-2 py-1 text-sm h-48 font-mono"
                            value={row.editContent}
                            onChange={(e) => patchRow(d.id, { editContent: e.target.value })}
                            disabled={row.saving}
                          />
                        </div>
                        <div className="flex gap-2 justify-end">
                          <button
                            type="button"
                            onClick={() => cancelEdit(d)}
                            disabled={row.saving}
                            className="text-xs px-3 py-1 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            キャンセル
                          </button>
                          <button
                            type="submit"
                            disabled={row.saving}
                            className="text-xs px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-md disabled:opacity-50"
                          >
                            {row.saving ? '保存中…' : '変更を保存'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
