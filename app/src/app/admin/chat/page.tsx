/**
 * チャットの切り替え画面（/admin/chat）。
 *
 * 今の状態（オン／オフとその理由、期限、今日の受付数と上限、最後に切り替えた時刻）を出し、
 * 「オンにする」「今すぐオフにする」で切り替える。時刻は日本時間で表示する。
 * 状態を読めないときも、チャットはオフとして扱われることを出す。
 * 今日の受付数を戻す操作と、1 日の上限を変える操作は置かない（費用の天井を画面から外せないようにするため）。
 * 切り替えの直後に最新の状態を出すため、要求ごとにサーバー側で読む（force-dynamic）。
 */
import Link from 'next/link';
import ChatControlPanel from './ChatControlPanel';
import {
  READ_FAILED_MESSAGE,
  describeChatControl,
  enableDurationLabel,
  type ChatControlTone,
} from './chatControlDisplay';
import { loadChatControlView } from './loadChatControlView';

export const dynamic = 'force-dynamic';

/** 見出しの色。オンは緑、上限で止まっているときは黄、オフは灰。 */
const TONE_CLASS: Record<ChatControlTone, string> = {
  on: 'bg-green-50 border-green-300 text-green-800',
  paused: 'bg-yellow-50 border-yellow-300 text-yellow-800',
  off: 'bg-gray-50 border-gray-300 text-gray-800',
};

export default async function ChatControlPage() {
  // 現在時刻は 1 回だけ取る。読めなければ view は null。
  const view = await loadChatControlView(Date.now());
  const display = view ? describeChatControl(view) : null;

  return (
    <main className="mx-auto max-w-4xl p-8">
      <div className="flex justify-between items-end mb-6">
        <div>
          <h1 className="text-xl font-bold">チャットの切り替え</h1>
          <p className="text-sm text-gray-600">
            来館者の AI チャットの受付をオン・オフします。オンは期限つきで、時間が来ると自動的にオフになります。
          </p>
        </div>
        <Link href="/admin" className="text-sm text-blue-600 hover:underline whitespace-nowrap">
          ← 管理トップへ戻る
        </Link>
      </div>

      {/* 今の状態。読めなかったときは、オフとして扱われることだけを出す。 */}
      <section className="mb-8">
        <h2 className="font-semibold mb-2">今の状態</h2>
        {display ? (
          <div className={`rounded-md border p-4 ${TONE_CLASS[display.tone]}`}>
            <p className="text-lg font-bold">{display.headline}</p>
            <p className="text-sm mt-1">{display.detail}</p>
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm text-gray-800">
              <dt className="text-gray-600">今日（{display.today}）の受付数</dt>
              <dd>{display.usage}</dd>
              <dt className="text-gray-600">最後にオンにした時刻</dt>
              <dd>{display.enabledAt}</dd>
              <dt className="text-gray-600">最後に切り替えた時刻</dt>
              <dd>{display.updatedAt}</dd>
            </dl>
          </div>
        ) : (
          <div className="rounded-md border border-red-300 bg-red-50 p-4 text-sm text-red-700">
            {READ_FAILED_MESSAGE}
          </div>
        )}
        <p className="mt-2 text-xs text-gray-500">時刻は日本時間です。受付数は日本時間の 0 時に 0 に戻ります。</p>
      </section>

      <section>
        <h2 className="font-semibold mb-2">切り替え</h2>
        <ChatControlPanel durationLabel={enableDurationLabel()} />
      </section>
    </main>
  );
}
