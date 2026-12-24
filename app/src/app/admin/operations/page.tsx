/**
 * 運用モニタリング画面（/admin/operations）。
 *
 * チャットのログを見てラベルを補強する運用（場所が出なかった質問やエラーの確認 → スポット編集・
 * 定番のラベルへの追加）を管理画面内で完結させるため、次の 4 ウィジェットを並べる。
 * Cloud Monitoring Dashboard 構築の代替。
 *
 *   - よく使われている自由ラベル （Firestore 集計）
 *   - 最近の質問（10 件）        （ログ照会の境界 lib/ops）
 *   - 場所が出なかった質問       （ログ照会の境界 lib/ops。過去 7 日・最大 2,000 件を読み、
 *                                  似た書き方の質問をエリアごとにまとめて、多い順に出す）
 *   - エラーになった質問         （ログ照会の境界 lib/ops）
 *   + まとめ（費用の目安の平均・過去 24 時間に答えた質問の数）と、費用の目安の計算条件（モデル・単価・為替）
 *
 * 各データソースは個別に失敗を握り、片方が失敗してもページ全体は表示する。
 * ラベル候補・エリア名は safeFetch ラッパ、ログ由来の 4 区画は loadChatLogSections で実現する。
 * 失敗側のウィジェットだけが赤字で fallback 表示し、ログの照会が未設定（LOG_QUERY=none）なら灰色の文言を出す。
 * SSR の鮮度を優先するため `force-dynamic`。リロードは画面再読み込みで運用する。
 */

import Link from 'next/link';
import { getRepositories } from '@/lib/data';
import { env } from '@/lib/env';
import {
  loadLabelPromotionCandidates,
  type LabelPromotionCandidate,
} from '@/lib/labelSuggestion';
import { logger } from '@/lib/logger';
import {
  getChatLogQuery,
  loadChatLogSections,
  sectionDataOr,
  sectionMessages,
  type ChatLogQuery,
} from '@/lib/ops';
import { describeCostAssumptions, type CostAssumptionTone } from '@/lib/ops/costAssumptions';
import ErrorChatsWidget from '@/components/admin/operations/ErrorChatsWidget';
import LabelSuggestionsWidget from '@/components/admin/operations/LabelSuggestionsWidget';
import NoHitChatsWidget from '@/components/admin/operations/NoHitChatsWidget';
import RecentChatsWidget from '@/components/admin/operations/RecentChatsWidget';
import SummaryPanel from '@/components/admin/operations/SummaryPanel';

export const dynamic = 'force-dynamic';

// 取得時刻表示用のフォーマッタ。JST 固定（運用者は国内想定）。
const FETCHED_AT_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Tokyo',
});

// 費用の目安の計算条件の値の色。設定済みは通常、未設定は灰色、不正は赤。
const COST_TONE_CLASS: Record<CostAssumptionTone, string> = {
  normal: '',
  muted: 'text-gray-500',
  error: 'text-red-600',
};

/**
 * 個別データソースの失敗を握りつぶし、ウィジェットの fallback 表示用エラーメッセージを返す。
 * 片方のウィジェットが落ちても他が表示できることを保証する。
 */
async function safeFetch<T>(
  source: string,
  fn: () => Promise<T>,
  fallback: T
): Promise<{ data: T; error: string | null }> {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await logger.error({
      event: 'admin.operations.fetch_failed',
      source,
      error: message,
    });
    return { data: fallback, error: 'データの取得に失敗しました。' };
  }
}

// areaId → name の Map を構築。各ウィジェットが areaId からエリア名へ解決するために共有する。
async function fetchAreaNameMap(): Promise<Map<string, string>> {
  const areas = await getRepositories().areas.list();
  const map = new Map<string, string>();
  for (const area of areas) {
    if (area.id) map.set(area.id, area.name || area.id);
  }
  return map;
}

// ログ照会の実装を得る。設定の誤り（LOG_GCP_PROJECT_ID 未設定など）で throw したら Error のまま返し、
// loadChatLogSections が全区画を障害として出す（ログ admin.operations.fetch_failed もそちらで出す）。
function resolveChatLogQuery(): ChatLogQuery | Error {
  try {
    return getChatLogQuery();
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

export default async function OperationsPage() {
  const fetchedAt = new Date();

  // 5 系統を並列フェッチ。ラベル候補・エリア名は safeFetch、ログ由来の 4 区画は loadChatLogSections が
  // 失敗を握るので、1 つの失敗で全体は落ちない。
  const [labelCandidates, areaNameMap, chatLogs] = await Promise.all([
    safeFetch<LabelPromotionCandidate[]>(
      'labelPromotionCandidates',
      // スポットと、足した定番のラベルのどちらかが読めなければ失敗になり、候補は出さない
      () => loadLabelPromotionCandidates(),
      []
    ),
    safeFetch<Map<string, string>>(
      'areaNameMap',
      () => fetchAreaNameMap(),
      new Map()
    ),
    loadChatLogSections(resolveChatLogQuery(), fetchedAt),
  ]);

  const summary = sectionDataOr(chatLogs.summary, null);
  // 費用の目安の計算条件は、今のサーバーの設定から読む（表示の判定は lib/ops/costAssumptions）。
  const costAssumptions = describeCostAssumptions(env);

  return (
    <main className="mx-auto max-w-6xl p-8">
      <div className="flex justify-between items-end mb-4">
        <div>
          <h1 className="text-xl font-bold">運用モニタリング</h1>
          <p className="text-xs text-gray-500 mt-1">
            取得時刻: {FETCHED_AT_FORMATTER.format(fetchedAt)}
          </p>
        </div>
        <Link
          href="/admin"
          className="text-sm text-blue-600 hover:underline whitespace-nowrap"
        >
          ← 管理トップへ戻る
        </Link>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        <LabelSuggestionsWidget
          candidates={labelCandidates.data}
          errorMessage={labelCandidates.error}
        />
        <div className="space-y-4">
          <SummaryPanel
            recentEntries={summary?.recentEntries ?? []}
            requestCountLast24h={summary?.requestCountLast24h.count ?? null}
            requestCountTruncated={summary?.requestCountLast24h.truncated ?? false}
            {...sectionMessages(chatLogs.summary)}
          />
          <section className="border border-gray-200 rounded-md p-4">
            <h2 className="font-semibold mb-1">費用の目安の計算条件</h2>
            <p className="text-xs text-gray-500 mb-3">
              トークンは、AI が文章の量を数える単位です。
            </p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {costAssumptions.rows.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-xs text-gray-500">{row.label}</dt>
                  <dd className={`text-sm text-right ${COST_TONE_CLASS[row.tone]}`}>{row.value}</dd>
                </div>
              ))}
            </dl>
            {costAssumptions.notices.map((notice) => (
              <p
                key={notice.text}
                className={`text-xs mt-2 ${notice.tone === 'error' ? 'text-red-600' : 'text-gray-500'}`}
              >
                {notice.text}
              </p>
            ))}
            <p className="text-xs text-gray-500 mt-2">{costAssumptions.footnote}</p>
          </section>
        </div>
      </div>

      <div className="space-y-4">
        {/* エリア名だけ読めなかったとき、3 つの一覧が全行「不明」になりリンクも消えるため、手前に 1 か所だけ知らせる。 */}
        {areaNameMap.error && (
          <p className="text-sm text-red-600">
            エリア名を読めませんでした。一覧のエリアは「不明」と出て、「スポットを見直す」のリンクも出ません。画面を読み込み直してください。
          </p>
        )}
        <RecentChatsWidget
          entries={sectionDataOr(chatLogs.recentChats, [])}
          areaNameMap={areaNameMap.data}
          {...sectionMessages(chatLogs.recentChats)}
        />
        <NoHitChatsWidget
          noHitChats={sectionDataOr(chatLogs.noHitChats, { entries: [], truncated: false })}
          areaNameMap={areaNameMap.data}
          {...sectionMessages(chatLogs.noHitChats)}
        />
        <ErrorChatsWidget
          entries={sectionDataOr(chatLogs.errorChats, [])}
          areaNameMap={areaNameMap.data}
          {...sectionMessages(chatLogs.errorChats)}
        />
      </div>
    </main>
  );
}
