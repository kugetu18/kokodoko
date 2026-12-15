'use client';

/**
 * チャットの切り替えのボタン（オンにする／今すぐオフにする）。
 *
 * 送信は POST /api/admin/chat-control。成功したら router.refresh() でサーバー側の状態を読み直し、
 * 画面の表示を更新する。期限の長さはサーバー側で決めるので、ここからは送らない。
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  /** オンにするボタンに書く長さ（例：「3 時間」）。 */
  durationLabel: string;
}

export default function ChatControlPanel({ durationLabel }: Props) {
  const router = useRouter();
  // 送信中はボタンを押せなくする。失敗したときの文言を出す。
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 切り替えを送る。失敗したら文言を出し、表示は読み直さない。
  async function send(action: 'enable' | 'disable') {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/chat-control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '切り替えに失敗しました');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '切り替えに失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => send('enable')}
          disabled={busy}
          className="px-4 py-2 rounded-md bg-blue-600 text-white text-sm hover:bg-blue-700 disabled:opacity-50"
        >
          オンにする（{durationLabel}）
        </button>
        <button
          type="button"
          onClick={() => send('disable')}
          disabled={busy}
          className="px-4 py-2 rounded-md border border-gray-300 bg-white text-gray-800 text-sm hover:bg-gray-50 disabled:opacity-50"
        >
          今すぐオフにする
        </button>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        オン中にもう一度「オンにする」を押すと、その時から{durationLabel}に延びます。
      </p>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}
