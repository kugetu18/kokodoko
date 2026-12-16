'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SpotLabelDomain } from '@/lib/types';

// 施設タイプの選択肢。SpotLabelDomain と同じ enum をユーザー向けラベル付きで列挙する。
// 「未設定」を選んだ場合は domain フィールドを送らない（すべての施設タイプのラベルが選べる扱い）。
const DOMAIN_OPTIONS: ReadonlyArray<{ value: SpotLabelDomain | ''; label: string }> = [
  { value: '',           label: '未設定（すべての施設タイプ）' },
  { value: 'shrine',     label: '神社・寺院' },
  { value: 'zoo',        label: '動物園' },
  { value: 'theme-park', label: 'テーマパーク・遊園地' },
];

export default function NewAreaForm() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [domain, setDomain] = useState<SpotLabelDomain | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('エリア名を入力してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/areas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...(domain ? { domain } : {}) }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'エリア作成に失敗しました');
      router.push(`/admin/areas/${data.area.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '作成に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-start">
      <div className="flex-1">
        <input
          className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
          placeholder="例: 1F、本館、西エリア"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {error && <div className="text-xs text-red-600 mt-1">{error}</div>}
      </div>
      <select
        className="border border-gray-300 rounded-md px-3 py-2 text-sm"
        value={domain}
        onChange={(e) => setDomain(e.target.value as SpotLabelDomain | '')}
        title="施設タイプ：選ぶと、スポットのラベルの「施設タイプ別」タブに、そのタイプ向けのラベルが出ます"
      >
        {DOMAIN_OPTIONS.map((opt) => (
          <option key={opt.value || 'none'} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={busy}
        className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm disabled:opacity-50"
      >
        {busy ? '作成中…' : 'エリアを作成'}
      </button>
    </form>
  );
}
