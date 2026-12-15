/**
 * 運用モニタリング画面の「アウトプットエラー」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名（取得できれば。chat.failed は「不明」）
 *   - userMessage（60 文字でトリム。chat.failed は欠落の可能性あり）
 *   - エラー種別バッジ
 *
 * 種別バッジの色は重要度ではなく可読性で配色（赤=失敗、橙=トランケート、黄=パース失敗）。
 */

import type { ChatErrorLogEntry } from '@/lib/ops/types';
import { formatDateTime, resolveAreaName, truncateUserMessage } from './lib';

interface Props {
  entries: ReadonlyArray<ChatErrorLogEntry>;
  areaNameMap: ReadonlyMap<string, string>;
  // 障害（照会の失敗）。赤字で出す。
  errorMessage?: string | null;
  // 未設定（LOG_QUERY=none）。灰色で出す。errorMessage があればそちらを優先する。
  unavailableMessage?: string | null;
}

// 種別ごとのバッジ表示。色は Tailwind のユーティリティクラスで決め打ち。
// 追加 event を増やしたら以下のマップにエントリを足す。未知 event は灰色で出す。
const EVENT_BADGE: Record<string, { label: string; className: string }> = {
  'chat.failed': {
    label: 'failed',
    className: 'bg-red-100 text-red-700 border-red-200',
  },
  'chat.max_tokens_truncated': {
    label: 'max_tokens_truncated',
    className: 'bg-orange-100 text-orange-700 border-orange-200',
  },
  'chat.answer_parse_failed': {
    label: 'answer_parse_failed',
    className: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  },
  'chat.stage1_parse_failed': {
    label: 'stage1_parse_failed',
    className: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  },
};

function badgeFor(event: string) {
  return (
    EVENT_BADGE[event] ?? {
      label: event,
      className: 'bg-gray-100 text-gray-700 border-gray-200',
    }
  );
}

export default function ErrorChatsWidget({
  entries,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">④ アウトプットエラー</h2>
        <p className="text-xs text-gray-500 mt-1">
          Stage1/Stage2 パース失敗・出力トークン上限到達・リクエスト失敗を横断表示します（過去 7 日）。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">直近にエラーは発生していません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => {
            const b = badgeFor(e.event);
            return (
              <li
                key={e.insertId}
                className="grid grid-cols-[auto_auto_1fr_auto] items-center gap-x-3 py-1.5 text-sm"
              >
                <span className="text-xs text-gray-500 font-mono">
                  {formatDateTime(e.timestamp)}
                </span>
                <span className="text-xs text-gray-700 whitespace-nowrap">
                  {resolveAreaName(e.areaId, areaNameMap)}
                </span>
                <span className="truncate">
                  {e.userMessage ? `「${truncateUserMessage(e.userMessage)}」` : (
                    <span className="text-gray-400">（質問文なし）</span>
                  )}
                </span>
                <span
                  className={`text-[10px] font-mono px-2 py-0.5 rounded border whitespace-nowrap ${b.className}`}
                >
                  {b.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
