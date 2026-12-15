/**
 * 運用モニタリング画面の「直近 10 件のチャット」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名
 *   - userMessage（60 文字でトリム）
 *   - estimatedCostJpy
 *   - checkedSpotIds.length（📍 件数）
 *
 * サマリ系（平均コスト・過去 24h 件数）は別ウィジェット `SummaryPanel` 側で表示する。
 */

import type { ChatLogEntry } from '@/lib/ops/types';
import { formatDateTime, resolveAreaName, truncateUserMessage } from './lib';

interface Props {
  entries: ReadonlyArray<ChatLogEntry>;
  areaNameMap: ReadonlyMap<string, string>;
  // 障害（照会の失敗）。赤字で出す。
  errorMessage?: string | null;
  // 未設定（LOG_QUERY=none）。灰色で出す。errorMessage があればそちらを優先する。
  unavailableMessage?: string | null;
}

// 表示通貨記号は ¥。estimatedCostJpy は小数点第 2 位まで（hairline 単位の差は捨てる）。
function formatCost(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return `¥${value.toFixed(2)}`;
}

export default function RecentChatsWidget({
  entries,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">② 直近 10 件のチャット</h2>
        <p className="text-xs text-gray-500 mt-1">
          実トラフィックの肌感とコスト・該当件数を把握します。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">まだチャットログがありません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => (
            <li
              key={e.insertId}
              className="grid grid-cols-[auto_auto_1fr_auto_auto] items-center gap-x-3 py-1.5 text-sm"
            >
              <span className="text-xs text-gray-500 font-mono">
                {formatDateTime(e.timestamp)}
              </span>
              <span className="text-xs text-gray-700 whitespace-nowrap">
                {resolveAreaName(e.areaId, areaNameMap)}
              </span>
              <span className="truncate">
                「{truncateUserMessage(e.userMessage)}」
              </span>
              <span className="text-xs text-gray-600 whitespace-nowrap">
                {formatCost(e.estimatedCostJpy)}
              </span>
              <span className="text-xs text-gray-600 whitespace-nowrap">
                📍{e.checkedSpotIds?.length ?? 0}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
