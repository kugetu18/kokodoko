/**
 * 運用モニタリング画面の「直近の該当なし応答」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名
 *   - userMessage（60 文字でトリム）
 *
 * 表示対象は `checkedSpotIds=[]` かつ `fallbackSpotIdUsed=null` の chat.answer_generated。
 * 取得は ChatLogQuery.noHitChats（@/lib/ops）が担当する。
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

export default function NoHitChatsWidget({
  entries,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">③ 直近の該当なし応答</h2>
        <p className="text-xs text-gray-500 mt-1">
          labels 補強の最優先候補（過去 7 日）。対応するラベルがあれば追加、なければ自由ラベルで付与してください。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">直近に該当なし応答は発生していません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => (
            <li
              key={e.insertId}
              className="grid grid-cols-[auto_auto_1fr] items-center gap-x-3 py-1.5 text-sm"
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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
