/**
 * 運用モニタリング画面の「最近の質問（10 件）」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名
 *   - userMessage（60 文字でトリム）
 *   - estimatedCostJpy
 *   - checkedSpotIds.length（📍 件数）
 *
 * サマリ系（費用の目安の平均・過去 24 時間に答えた質問の数）は別ウィジェット `SummaryPanel` 側で表示する。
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

// 行の並び。sm 未満は 1 行目に日時・エリア名・右端の項目、2 行目に質問文を全幅で出す
// （質問文を 1 行に押し込むと幅が足りず読めなくなるため）。DOM の順は日時・エリア名・質問文・右端の項目のまま、
// 右端の項目だけを明示的に 1 行目へ置くので、読み上げの順は自然なまま。sm 以上は 1 行に並べ、
// 長いエリア名は最大幅（12rem）で省略して質問文の幅を残す（全文は title）。
const ROW_CLASS =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-1.5 text-sm';
const QUESTION_CLASS =
  'col-span-3 row-start-2 min-w-0 break-words sm:col-span-1 sm:row-auto sm:truncate';
const TRAILING_CLASS = 'col-start-3 row-start-1 whitespace-nowrap sm:col-auto sm:row-auto';

export default function RecentChatsWidget({
  entries,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">② 最近の質問（10 件）</h2>
        <p className="text-xs text-gray-500 mt-1">
          最近の質問と、1 問ごとの費用の目安、答えに出た場所の数（📍。案内所などのピンは数えません）です。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">まだ質問の記録がありません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => (
            <li
              key={e.insertId}
              className={ROW_CLASS}
            >
              <span className="text-xs text-gray-500 font-mono whitespace-nowrap">
                {formatDateTime(e.timestamp)}
              </span>
              <span
                title={resolveAreaName(e.areaId, areaNameMap)}
                className="min-w-0 truncate text-xs text-gray-700 sm:max-w-[12rem]"
              >
                {resolveAreaName(e.areaId, areaNameMap)}
              </span>
              <span className={QUESTION_CLASS}>
                「{truncateUserMessage(e.userMessage)}」
              </span>
              {/* 費用と📍は 1 つの右端の項目にまとめる（sm 未満で 1 行目の右端に置くため）。 */}
              <span className={`${TRAILING_CLASS} flex gap-x-3 text-xs text-gray-600`}>
                <span>{formatCost(e.estimatedCostJpy)}</span>
                <span>📍{e.checkedSpotIds?.length ?? 0}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
