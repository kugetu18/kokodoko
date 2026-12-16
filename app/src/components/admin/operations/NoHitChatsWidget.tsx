/**
 * 運用モニタリング画面の「場所が出なかった質問」ウィジェット。
 *
 * 表示項目：
 *   - timestamp（HH:MM）
 *   - エリア名
 *   - userMessage（60 文字でトリム）
 *   - エリアの編集画面（スポットの配置の節）へのリンク。エリア名が「不明」の行には付けない
 *
 * 表示対象は、通常のピンが 1 本も立たなかった chat.answer_generated（該当なしのときのピンを立てた回答も含む）。
 * 取得は ChatLogQuery.noHitChats（@/lib/ops）が担当する。
 */

import Link from 'next/link';
import type { ChatLogEntry } from '@/lib/ops/types';
import { formatDateTime, noHitAreaHref, resolveAreaName, truncateUserMessage } from './lib';

interface Props {
  entries: ReadonlyArray<ChatLogEntry>;
  areaNameMap: ReadonlyMap<string, string>;
  // 障害（照会の失敗）。赤字で出す。
  errorMessage?: string | null;
  // 未設定（LOG_QUERY=none）。灰色で出す。errorMessage があればそちらを優先する。
  unavailableMessage?: string | null;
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

export default function NoHitChatsWidget({
  entries,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">③ 場所が出なかった質問</h2>
        <p className="text-xs text-gray-500 mt-1">
          答えに場所が出なかった最近の質問です（過去 7 日・最大 10 件）。ナレッジだけで答えた質問や、案内所などのピンを立てた質問も入ります。合うスポットがあれば、そのスポットにラベルを足してください（ラベルの一覧に無い語は自由ラベルで）。
        </p>
      </header>

      {errorMessage ? (
        <p className="text-sm text-red-600">{errorMessage}</p>
      ) : unavailableMessage ? (
        <p className="text-sm text-gray-500">{unavailableMessage}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-gray-500">過去 7 日に、場所が出なかった質問はありません。</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {entries.map((e) => {
            // エリア名は表示とリンクの読み上げの両方に使うので 1 回だけ求める。
            const areaName = resolveAreaName(e.areaId, areaNameMap);
            const href = noHitAreaHref(e.areaId, areaNameMap);
            return (
              <li
                key={e.insertId}
                className={ROW_CLASS}
              >
                <span className="text-xs text-gray-500 font-mono whitespace-nowrap">
                  {formatDateTime(e.timestamp)}
                </span>
                {/* sm 以上は列が内容の幅になるので、長いエリア名が質問文を押しつぶさないよう最大幅を決めて省略し、全文は title で見せる。 */}
                <span title={areaName} className="min-w-0 truncate text-xs text-gray-700 sm:max-w-[12rem]">
                  {areaName}
                </span>
                <span className={QUESTION_CLASS}>
                  「{truncateUserMessage(e.userMessage)}」
                </span>
                {/* 行の文言が同じになるので、読み上げ用にエリア名を含める。リンクが無い行も列をそろえる。 */}
                {href ? (
                  <Link
                    href={href}
                    aria-label={`${areaName}のスポットを見直す`}
                    className={`${TRAILING_CLASS} text-xs text-blue-600 hover:underline`}
                  >
                    スポットを見直す
                  </Link>
                ) : (
                  <span className={TRAILING_CLASS} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
