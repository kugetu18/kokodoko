'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function AreaListActions({ areaId }: { areaId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function handleDelete() {
    if (!confirm('このエリアと配下のスポット・QR アンカーをまとめて削除します。よろしいですか？')) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/areas/${areaId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      router.refresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : '削除に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={busy}
      className="text-xs text-red-600 hover:underline disabled:opacity-50"
    >
      削除
    </button>
  );
}
