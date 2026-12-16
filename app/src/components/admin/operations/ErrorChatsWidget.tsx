/**
 * 運用モニタリング画面の「エラーになった質問」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名（取得できれば。chat.failed は「不明」）
 *   - userMessage（60 文字でトリム。chat.failed は欠落の可能性あり）
 *   - エラー種別バッジ（職員向けの日本語。元のイベント名は title 属性に持たせ、開発者が調査で原文を見られるようにする）
 *
 * 種別バッジの色は重要度ではなく可読性で配色（赤=来館者にエラー表示、橙=出力が途中で切れた、黄=読み取れなかった）。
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
    label: '来館者にエラー表示',
    className: 'bg-red-100 text-red-700 border-red-200',
  },
  'chat.max_tokens_truncated': {
    label: 'AI の出力が途中で切れた',
    className: 'bg-orange-100 text-orange-700 border-orange-200',
  },
  'chat.answer_parse_failed': {
    label: '答えの文を読み取れず',
    className: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  },
  'chat.stage1_parse_failed': {
    label: '場所を探せず',
    className: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  },
};

// 行の並び。sm 未満は 1 行目に日時・エリア名・右端の項目、2 行目に質問文を全幅で出す
// （質問文を 1 行に押し込むと幅が足りず読めなくなるため）。DOM の順は日時・エリア名・質問文・右端の項目のまま、
// 右端の項目だけを明示的に 1 行目へ置くので、読み上げの順は自然なまま。sm 以上は 1 行に並べ、
// 長いエリア名は最大幅（12rem）で省略して質問文の幅を残す（全文は title）。
const ROW_CLASS =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-1.5 text-sm';
const QUESTION_CLASS =
  'col-span-3 row-start-2 min-w-0 break-words sm:col-span-1 sm:row-auto sm:truncate';
const TRAILING_CLASS = 'col-start-3 row-start-1 whitespace-nowrap sm:col-auto sm:row-auto';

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
        <h2 className="font-semibold">④ エラーになった質問</h2>
        <p className="text-xs text-gray-500 mt-1">
          AI の処理でうまくいかなかったことの記録です（過去 7 日・最大 10 件）。1 つの質問が何行かに分かれて出ることがあります。来館者に答えが返っている場合もあります。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">過去 7 日に、エラーになった質問はありません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => {
            const b = badgeFor(e.event);
            return (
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
                  {e.userMessage ? `「${truncateUserMessage(e.userMessage)}」` : (
                    <span className="text-gray-400">（質問文は記録されていません）</span>
                  )}
                </span>
                <span
                  title={e.event}
                  className={`${TRAILING_CLASS} justify-self-end text-[10px] px-2 py-0.5 rounded border ${b.className}`}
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
