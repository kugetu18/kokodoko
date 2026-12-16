'use client';

/**
 * エリアごとの「答えられないときの返答」設定フォーム。
 *
 * - fallbackMessage: AI が答えられないときに返す文（200字まで）
 * - fallbackSpotId: 答えられないときにピンを立てるスポット id（同エリア内）
 *
 * 保存時のバリデーション:
 *   - fallbackSpotId 指定 + fallbackMessage 空 → クライアント側でエラー（API 側でも二重チェック）
 *   - 値が変更されていない場合は送信しない
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Area, Spot } from '@/lib/types';

interface Props {
  area: Area;
  spots: Spot[];
}

export default function FallbackForm({ area, spots }: Props) {
  const router = useRouter();
  const [message, setMessage] = useState(area.fallbackMessage ?? '');
  const [spotId, setSpotId] = useState(area.fallbackSpotId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const trimmedMessage = message.trim();
  const trimmedSpotId = spotId.trim();
  const dirty =
    trimmedMessage !== (area.fallbackMessage ?? '') ||
    trimmedSpotId !== (area.fallbackSpotId ?? '');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    // クライアント側バリデーション（UI 即時フィードバック用、API 側でも検証する）
    if (trimmedSpotId && !trimmedMessage) {
      setError('ピンを立てるときは、返す文も入力してください');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/areas/${area.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // 空文字は null で送り、サーバー側で「クリア」と解釈させる
        body: JSON.stringify({
          fallbackMessage: trimmedMessage.length > 0 ? trimmedMessage : null,
          fallbackSpotId: trimmedSpotId.length > 0 ? trimmedSpotId : null,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '保存に失敗しました');
      setSavedAt(Date.now());
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          答えられないときに返す文
        </label>
        <textarea
          className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
          rows={3}
          placeholder="例: 詳細はインフォメーションカウンターでご確認ください"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={200}
        />
        <p className="text-xs text-gray-500 mt-1">
          空欄なら「申し訳ございません、ご質問の内容についてはお答えできかねます。」を返します（200 文字まで）。
        </p>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          そのときマップにピンを立てるスポット
        </label>
        <select
          className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm bg-white"
          value={spotId}
          onChange={(e) => setSpotId(e.target.value)}
        >
          <option value="">(なし)</option>
          {spots.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-gray-500 mt-1">
          案内所などを選ぶと、答えられないときにそのスポットにピンを立てます。上の「返す文」も入力してください。
        </p>
      </div>

      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy || !dirty}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm disabled:opacity-50"
        >
          {busy ? '保存中…' : '保存'}
        </button>
        {savedAt && !dirty && (
          <span className="text-xs text-green-700">保存しました</span>
        )}
      </div>
    </form>
  );
}
