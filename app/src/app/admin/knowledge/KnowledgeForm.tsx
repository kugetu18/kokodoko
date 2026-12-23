'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  // 登録時に紐付けるエリア ID。全エリア共通のナレッジ画面では GLOBAL_AREA_ID を渡す。
  areaId: string;
}

export default function KnowledgeForm({ areaId }: Props) {
  const router = useRouter();
  // 見出し（label）と入力欄を結び付ける id。name は付けない（画面の準備前に送信されると、
  // 入力内容が URL に載ってしまうため）。
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const contentId = `${idPrefix}-content`;
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      setError('タイトルと本文を入力してください');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch('/api/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content, areaId }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '登録に失敗しました');
      setTitle('');
      setContent('');
      const synced: string | undefined = data.doc?.syncStatus;
      if (synced === 'failed') {
        // 保存はされているがチャットで使える状態にできなかった（詳細は一覧の「エラー」に出る）。
        // もう一度登録すると二重になるので、保存済みであることを明記する。
        setError(
          `登録しましたが、チャットで使える状態にできませんでした（${data.doc?.syncError || '原因は不明です'}）。` +
            'もう一度登録すると二重になるので、一覧の「編集」から保存し直してください。',
        );
      } else if (synced === 'synced') {
        setInfo('登録しました。すぐにチャットで使われます');
      } else {
        setInfo('登録しました。反映まで数分かかることがあります');
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登録に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 text-sm">
      <div>
        {/* 必須の印は見た目だけに残し、読み上げには aria-required で伝える */}
        <label htmlFor={titleId} className="block text-xs text-gray-600 mb-0.5">
          タイトル <span aria-hidden="true">*</span>
        </label>
        <input
          id={titleId}
          aria-required="true"
          className="w-full border border-gray-300 rounded-md px-2 py-1"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例: 営業時間案内"
        />
      </div>
      <div>
        <label htmlFor={contentId} className="block text-xs text-gray-600 mb-0.5">
          本文 <span aria-hidden="true">*</span>
        </label>
        <textarea
          id={contentId}
          aria-required="true"
          className="w-full border border-gray-300 rounded-md px-2 py-1 h-40 font-mono"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="施設の専門情報を自由テキストで記入。複数段落OK。"
        />
      </div>
      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
      {info && (
        <div className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-md p-2">
          {info}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md disabled:opacity-50"
      >
        {busy ? '登録中…' : 'ナレッジを登録'}
      </button>
    </form>
  );
}
