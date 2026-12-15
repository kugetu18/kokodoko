/**
 * 運用モニタリング画面のサマリパネル（自由ラベル昇格候補ウィジェットと並ぶ右カラム）。
 *
 * 表示項目：
 *   - 平均コスト ¥X.XX / req（直近 10 件の estimatedCostJpy 単純平均）
 *   - 過去 24h リクエスト数（chat.answer_generated の件数）
 *
 * 平均コストは RecentChatsWidget が受け取る entries から算出する。
 * ログの照会に失敗したケースは errorMessage（赤字）、照会が設定されていないケースは
 * unavailableMessage（灰色）を受け取って fallback 表示する。
 */

import type { ChatLogEntry } from '@/lib/ops/types';

interface Props {
  recentEntries: ReadonlyArray<ChatLogEntry>;
  // 過去 24h の件数。未取得時は null を渡す。
  requestCountLast24h: number | null;
  // 件数が上限で打ち切られたとき true（「N 件以上」と出す）。
  requestCountTruncated?: boolean;
  // 障害（照会の失敗）。赤字で出す。
  errorMessage?: string | null;
  // 未設定（LOG_QUERY=none）。灰色で出す。errorMessage があればそちらを優先する。
  unavailableMessage?: string | null;
}

// 直近 10 件の estimatedCostJpy 単純平均。未取得・無効値は除外し、母数 0 なら null を返す。
function averageCost(entries: ReadonlyArray<ChatLogEntry>): number | null {
  const values = entries
    .map((e) => e.estimatedCostJpy)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export default function SummaryPanel({
  recentEntries,
  requestCountLast24h,
  requestCountTruncated = false,
  errorMessage,
  unavailableMessage,
}: Props) {
  const avg = averageCost(recentEntries);
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">サマリ（直近）</h2>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : (
        <dl className="space-y-3">
          <div>
            <dt className="text-xs text-gray-500">平均コスト（直近 10 件）</dt>
            <dd className="text-lg font-semibold">
              {avg === null ? '-' : `¥${avg.toFixed(2)} / req`}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-gray-500">過去 24h リクエスト数</dt>
            <dd className="text-lg font-semibold">
              {requestCountLast24h === null
                ? '-'
                : `${requestCountLast24h.toLocaleString('ja-JP')} 件${requestCountTruncated ? '以上' : ''}`}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
