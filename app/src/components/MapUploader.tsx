'use client';

/**
 * マップ画像アップローダ。選んだ画像をサーバへ送る（縦横比はサーバーが保存した画像から計算する）。
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  areaId: string;
  hasExisting: boolean;
}

export default function MapUploader({ areaId, hasExisting }: Props) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('画像ファイルを選択してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`/api/areas/${areaId}/map`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'アップロードに失敗しました');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'アップロードに失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2">
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        className="block text-sm"
      />
      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
      <button
        type="submit"
        disabled={busy || !file}
        className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm disabled:opacity-50"
      >
        {busy ? 'アップロード中…' : hasExisting ? 'マップ画像を差し替え' : 'マップ画像をアップロード'}
      </button>
      <p className="text-xs text-gray-500">PNG / JPEG / WebP, 10MB まで（自動で WebP に変換します）</p>
    </form>
  );
}
