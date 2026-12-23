/**
 * 運用モニタリング画面の「場所が出なかった質問」ウィジェット。
 *
 * 似た書き方の質問（？の有無や「はどこですか」などの違いだけ）を、エリアごとにまとめ、回数の多い順に出す。
 * 場所を聞いていないと判定された回数のほうが多いまとまりは、本体の下の閉じた枠（details）に分ける。
 * 本体と枠の行は同じ形。枠は、当てはまるまとまりが無ければ出さない。
 *
 * 1 つのまとまりの行に出すもの：
 *   - 回数（人数ではなく回数）・最新の日時・エリア名・代表の文（60 文字でトリム）
 *   - 印（案内所などのピンの回数。加えて、本体の行は場所以外と判定された回数、枠の行は場所と判定された回数。
 *     行がもう一方の側にまじっていることが分かるようにするため。0 回のものは出さない）
 *   - エリアの編集画面（スポットの配置の節）へのリンク。エリア名が「不明」のまとまりには付けない。
 *     どの幅でも質問文の下の段の左端に置く（幅によって位置が動くと、どの行のリンクか追いにくいため）
 *   - 元の質問の一覧（details。ブラウザー側の JavaScript なしで開閉する。新しい順に最大 20 件）
 * 質問文は個人情報を含み得るので、画面・title・読み上げ・React の key のどこにも、60 文字を超えて出さない。
 * key には質問文を含む値を使わない（サーバーで描いたデータとしてページに埋め込まれるため）。
 * 出すまとまりは、本体と枠のそれぞれ上位 20 個まで。残りは「ほかに n 個のまとまり」の 1 行にまとめる。
 * 取得の上限（2,000 件）に当たったときは、数が少なく出ていることを知らせる。
 *
 * 表示対象は、通常のピンが 1 本も立たなかった chat.answer_generated（該当なしのときのピンを立てた回答も含む）。
 * 取得は ChatLogQuery.noHitChats（@/lib/ops）、まとめ方は noHitGroups.ts が担当する。
 * 本体に何を出すか（障害・未設定・0 件・読み切れず 0 件・一覧）の判断は lib.ts の decideNoHitView。
 * 開発者が同じ記録を調べるための原文は、小さな「調べる人向け」の details に残す。
 */

import Link from 'next/link';
import type { NoHitChats } from '@/lib/ops/types';
import {
  formatDateTime,
  formatNoHitCount,
  decideNoHitMainMessage,
  decideNoHitView,
  formatNoHitEntriesRest,
  formatNoHitEntriesSummary,
  formatNoHitEntriesSummaryHidden,
  formatNoHitEntryMarks,
  formatNoHitGroupMarks,
  formatNoHitNonPlaceSummary,
  formatNoHitQuestion,
  formatNoHitRest,
  formatNoHitTruncatedNotice,
  NO_HIT_ENTRY_LIMIT,
  noHitAreaHref,
  resolveAreaName,
} from './lib';
import {
  countNonPlaceQuestions,
  groupNoHitChats,
  splitNoHitGroups,
  takeTopNoHitGroups,
  type NoHitGroup,
} from './noHitGroups';

interface Props {
  noHitChats: NoHitChats;
  areaNameMap: ReadonlyMap<string, string>;
  // 障害（照会の失敗）。赤字で出す。
  errorMessage?: string | null;
  // 未設定（LOG_QUERY=none）。灰色で出す。errorMessage があればそちらを優先する。
  unavailableMessage?: string | null;
}

// 注意の文の見た目。枠線と「注意：」の文字で出し、色だけで意味を伝えない。
const NOTICE_CLASS =
  'rounded border border-amber-300 bg-amber-50 px-2 py-1 text-sm text-amber-900';

// 印の見た目。枠線と文字で出し、色だけで意味を伝えない。
const MARK_CLASS =
  'whitespace-nowrap rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 text-xs text-gray-700';

// まとまり 1 つの行。本体と閉じた枠で同じ形を使う。
function NoHitGroupRow({
  group: g,
  areaNameMap,
  inNonPlaceBox,
}: {
  group: NoHitGroup;
  areaNameMap: ReadonlyMap<string, string>;
  inNonPlaceBox: boolean;
}) {
  // エリア名は表示とリンクの読み上げの両方に使うので 1 回だけ求める。
  const areaName = resolveAreaName(g.areaId, areaNameMap);
  const href = noHitAreaHref(g.areaId, areaNameMap);
  const marks = formatNoHitGroupMarks({
    fallbackPinCount: g.fallbackPinCount,
    // 本体と枠のどちらでも、その側の分け方と逆の判定がまじっている回数を出す。
    ...(inNonPlaceBox
      ? { placeCount: g.kindCounts.place }
      : { nonPlaceCount: countNonPlaceQuestions(g) }),
  });
  const shownEntries = g.entries.slice(0, NO_HIT_ENTRY_LIMIT);
  const entriesRest = formatNoHitEntriesRest(g.entries.length, shownEntries.length);
  return (
    <li className="py-2 text-sm">
      {/* 折り返せる並びにして、375px の幅でもはみ出さない。長いエリア名は省略せず折り返す。 */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="font-semibold whitespace-nowrap">{formatNoHitCount(g.count)}</span>
        <span className="text-xs text-gray-500 font-mono whitespace-nowrap">
          {formatDateTime(g.latestAt)}
        </span>
        <span className="min-w-0 break-words text-xs text-gray-700">{areaName}</span>
      </div>
      {/* まとめた形の文字（normalizedText・key）は画面にも title にも出さない。記号や空白が消えて縮むので、60 文字で切っても元の質問の 61 文字目以降が入ってしまうため。 */}
      <p
        className={`mt-0.5 min-w-0 break-words ${g.representative ? '' : 'text-gray-500'}`}
      >
        {formatNoHitQuestion(g.representative)}
      </p>
      {marks.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-1">
          {marks.map((m) => (
            <li key={m} className={MARK_CLASS}>
              {m}
            </li>
          ))}
        </ul>
      )}
      {/* リンクは質問文の下の段の左端に、どの幅でも同じ位置で出す。行の文言が同じになるので、読み上げ用にエリア名を含める。 */}
      {href && (
        <p className="mt-1 text-xs">
          <Link
            href={href}
            aria-label={`${areaName}のスポットを見直す`}
            className="text-blue-600 hover:underline whitespace-nowrap"
          >
            スポットを見直す
          </Link>
        </p>
      )}
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer text-blue-600">
          {formatNoHitEntriesSummary(g.entries.length)}
          <span className="sr-only">{formatNoHitEntriesSummaryHidden(g.representative)}</span>
        </summary>
        <ul className="mt-1 space-y-1">
          {shownEntries.map((e, entryIndex) => {
            const entryMarks = formatNoHitEntryMarks(e);
            return (
              // key は並びの番号（insertId は空や重複がありうるため）。insertId は調べる人向けに title へ出す。
              <li
                key={entryIndex}
                title={e.insertId}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
              >
                <span className="text-gray-500 font-mono whitespace-nowrap">
                  {formatDateTime(e.timestamp)}
                </span>
                <span className="min-w-0 break-words text-gray-800">
                  {formatNoHitQuestion(e.userMessage)}
                </span>
                {entryMarks.map((m) => (
                  <span key={m} className={MARK_CLASS}>
                    {m}
                  </span>
                ))}
              </li>
            );
          })}
        </ul>
        {entriesRest && <p className="mt-1 text-gray-500">{entriesRest}</p>}
      </details>
    </li>
  );
}

// 上位のまとまりの行と、入りきらなかった分の 1 行。
function NoHitGroupList({
  groups,
  areaNameMap,
  inNonPlaceBox,
}: {
  groups: readonly NoHitGroup[];
  areaNameMap: ReadonlyMap<string, string>;
  inNonPlaceBox: boolean;
}) {
  const page = takeTopNoHitGroups(groups);
  const restText = formatNoHitRest(page.restGroupCount, page.restCount);
  return (
    <>
      <ul className="divide-y divide-gray-100">
        {page.groups.map((g, groupIndex) => (
          // key は並びの番号。g.key は質問文を含むので、ページに埋め込まれないよう使わない。
          <NoHitGroupRow
            key={groupIndex}
            group={g}
            areaNameMap={areaNameMap}
            inNonPlaceBox={inNonPlaceBox}
          />
        ))}
      </ul>
      {restText && <p className="mt-2 text-xs text-gray-500">{restText}</p>}
    </>
  );
}

export default function NoHitChatsWidget({
  noHitChats,
  areaNameMap,
  errorMessage,
  unavailableMessage,
}: Props) {
  const { entries, truncated } = noHitChats;
  const view = decideNoHitView({
    errorMessage,
    unavailableMessage,
    entryCount: entries.length,
    truncated,
  });
  // 一覧を出さないときは、まとめる処理もしない。
  const { placeGroups, nonPlaceGroups } = splitNoHitGroups(
    view.kind === 'list' ? groupNoHitChats(entries) : [],
  );
  const mainMessage = decideNoHitMainMessage(
    placeGroups.length,
    nonPlaceGroups.length,
    truncated,
  );
  const truncatedNotice = formatNoHitTruncatedNotice(truncated, entries.length);

  return (
    <section className="border border-gray-200 rounded-md p-4">
      <header className="mb-3">
        <h2 className="font-semibold">③ 場所が出なかった質問</h2>
        <p className="text-xs text-gray-500 mt-1">
          答えに場所が出なかった過去 7 日の質問を、書き方の違い（？の有無や「はどこですか」など）だけをそろえてまとめ、回数の多い順に出しています。回数は人数ではありません。合うスポットがあれば、そのスポットにラベルを足してください（ラベルの一覧に無い語は自由ラベルで）。
        </p>
        <p className="text-xs text-gray-500 mt-1">
          「案内所などのピン」は、答えられず、案内所などのピンを立てた回数です。
        </p>
        <p className="text-xs text-gray-500 mt-1">
          「場所以外と判定」は AI が場所を聞いていない質問と判定した回数、「場所と判定」は場所を聞いた質問と判定した回数です。場所以外の回数のほうが多いまとまりは、「場所を聞いていない質問」の閉じた枠に分ける決まりです。個々の施設・設備の時間や料金だけを聞く質問は、AI が場所以外と判定することが多く、この枠に入ることがあります。施設や設備の不足を調べるときは、枠の中も確かめてください。
        </p>
        <details className="text-xs text-gray-500 mt-1">
          <summary className="cursor-pointer">調べる人向け</summary>
          <p className="mt-1 break-words">
            ログのイベント名は <code>chat.answer_generated</code>、条件は{' '}
            <code>NOT jsonPayload.checkedSpotIds:*</code> です。質問の種類は{' '}
            <code>jsonPayload.questionKind</code> です。
          </p>
        </details>
      </header>

      {view.kind === 'error' ? (
        <p className="text-sm text-red-600">{view.message}</p>
      ) : view.kind === 'unavailable' ? (
        <p className="text-sm text-gray-500">{view.message}</p>
      ) : view.kind === 'unread' ? (
        <p role="note" className={NOTICE_CLASS}>
          注意：{view.message}
        </p>
      ) : view.kind === 'empty' ? (
        <p className="text-sm text-gray-500">{view.message}</p>
      ) : (
        <>
          {truncatedNotice && (
            <p role="note" className={`mb-2 ${NOTICE_CLASS}`}>
              注意：{truncatedNotice}
            </p>
          )}
          {mainMessage ? (
            <p className="text-sm text-gray-500">{mainMessage}</p>
          ) : (
            <NoHitGroupList groups={placeGroups} areaNameMap={areaNameMap} inNonPlaceBox={false} />
          )}
          {nonPlaceGroups.length > 0 && (
            <details className="mt-3 border-t border-gray-200 pt-2">
              <summary className="cursor-pointer text-sm text-gray-700">
                {formatNoHitNonPlaceSummary(nonPlaceGroups.length)}
              </summary>
              <NoHitGroupList
                groups={nonPlaceGroups}
                areaNameMap={areaNameMap}
                inNonPlaceBox
              />
            </details>
          )}
        </>
      )}
    </section>
  );
}
