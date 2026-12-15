'use client';

/**
 * ピン施設名ラベル（エリア既定）の表示/非表示トグル。
 * エリア全体の設定なので、スポット編集パネルから外し
 * 「マップ画像」section に置く（MapEditor から移設）。
 *
 * 変更は /api/areas/[areaId] PATCH で反映し、router.refresh() で
 * サーバーコンポーネント側の area データを再取得 → MapEditor のピンプレビューにも反映する。
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  areaId: string;
  initialValue: 'show' | 'hide';
}

export default function SpotLabelDefaultControl({ areaId, initialValue }: Props) {
  const router = useRouter();
  const [value, setValue] = useState<'show' | 'hide'>(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 失敗時はロールバック。areas PATCH は spotLabelDefault 単独送信で fallback 系に影響なし。
  async function change(next: 'show' | 'hide') {
    if (next === value || busy) return;
    const prev = value;
    setValue(next);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/areas/${areaId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spotLabelDefault: next }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'エリア既定の保存に失敗しました');
      // MapEditor のピンプレビューに反映させるため、サーバー側 area を再取得。
      router.refresh();
    } catch (e) {
      setValue(prev);
      setError(e instanceof Error ? e.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-md bg-gray-50 border border-gray-200 p-2 text-xs">
      <div className="font-semibold text-gray-700 mb-1">
        ピン施設名ラベル（エリア既定）
      </div>
      <p className="text-[11px] text-gray-500 mb-1">
        一括の初期値。マップ全体に施設名が印字済みなら「非表示」に。各ピンの個別設定が優先されます。
      </p>
      <div className="inline-flex rounded border border-gray-300 overflow-hidden">
        {(['show', 'hide'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => change(v)}
            disabled={busy}
            className={`px-2 py-0.5 disabled:opacity-50 ${
              value === v
                ? 'bg-gray-800 text-white'
                : 'bg-white text-gray-700 hover:bg-gray-50'
            } ${v === 'hide' ? 'border-l border-gray-300' : ''}`}
          >
            {v === 'show' ? '表示' : '非表示'}
          </button>
        ))}
      </div>
      {error && <p className="mt-1 text-[11px] text-red-600">{error}</p>}
    </div>
  );
}
