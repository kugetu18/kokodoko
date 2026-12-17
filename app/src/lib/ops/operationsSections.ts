/**
 * 運用画面（/admin/operations）のログ由来 4 区画の状態を組み立てる。
 *
 * 区画ごとに次のどれかになる（描画はウィジェット側。ここは画面を描かずにテストできるように分けたもの）:
 *   - { state: 'ok'; data }      … 照会できた（data が空なら「0 件」）
 *   - { state: 'unsupported' }   … 照会の手段が設定されていない（LOG_QUERY=none）。灰色の文言で出す
 *   - { state: 'error' }         … 照会の失敗（障害）。赤字の文言で出す
 *
 * 期間は now から計算して渡す（該当なし・エラーは過去 7 日、件数は過去 24 時間）。
 * 失敗はログ admin.operations.fetch_failed に区画名（source）を付けて出す（従来の safeFetch と同じ）。
 * それ以外の副作用は無い。
 */
import { logger } from '@/lib/logger';
import { ChatLogQueryError } from './types';
import type { ChatCount, ChatErrorLogEntry, ChatLogEntry, ChatLogQuery, ChatLogQueryResult, NoHitChats } from './types';

export type SectionState<T> = { state: 'ok'; data: T } | { state: 'unsupported' } | { state: 'error' };

export interface ChatLogSummary {
  /** 平均コストの母数（直近の recentChats と同じもの）。 */
  recentEntries: ChatLogEntry[];
  /** 過去 24 時間の chat.answer_generated の件数。 */
  requestCountLast24h: ChatCount;
}

export interface ChatLogSections {
  recentChats: SectionState<ChatLogEntry[]>;
  noHitChats: SectionState<NoHitChats>;
  errorChats: SectionState<ChatErrorLogEntry[]>;
  /** 平均コスト＋24h 件数。どちらかが error なら error、どちらかが unsupported なら unsupported。 */
  summary: SectionState<ChatLogSummary>;
}

/** 各一覧の件数（最近の質問・エラー）。 */
export const SECTION_LIMIT = 10;
/** 場所が出なかった質問の最大件数。多い日は件数を数える用途なので、他の一覧より多く読む。 */
export const NO_HIT_LIMIT = 2000;
/** 該当なし応答・エラーの取得範囲。古すぎるイベントは運用判断のノイズになるため固定でクリップする。 */
export const LIST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** サマリの件数の取得範囲。 */
export const COUNT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 障害の文言（赤字）。 */
export const CHAT_LOG_ERROR_MESSAGE = 'データの取得に失敗しました。';
/** 未設定の文言（灰色）。 */
export const CHAT_LOG_UNAVAILABLE_MESSAGE = 'この環境では、チャットの記録を読む設定になっていません。';

function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function logFailure(source: string, e: unknown): Promise<void> {
  await logger.error({
    event: 'admin.operations.fetch_failed',
    source,
    // アダプタ側の警告ログ（ops.log_query_failed）と突き合わせられるよう、照会の種別を付ける。
    ...(e instanceof ChatLogQueryError ? { operation: e.operation } : {}),
    error: describeError(e),
  });
}

/** 1 区画の照会。reject も同期の throw も error にする。 */
async function load<T>(
  source: keyof Omit<ChatLogSections, 'summary'> | 'requestCount24h',
  fn: () => Promise<ChatLogQueryResult<T>>,
): Promise<SectionState<T>> {
  try {
    const result = await fn();
    return result.supported ? { state: 'ok', data: result.value } : { state: 'unsupported' };
  } catch (e) {
    await logFailure(source, e);
    return { state: 'error' };
  }
}

function combineSummary(
  recent: SectionState<ChatLogEntry[]>,
  count: SectionState<ChatCount>,
): SectionState<ChatLogSummary> {
  // 片方でも失敗していればパネル全体を障害として出す方が運用者に誤解させない
  if (recent.state === 'error' || count.state === 'error') return { state: 'error' };
  if (recent.state === 'unsupported' || count.state === 'unsupported') return { state: 'unsupported' };
  return { state: 'ok', data: { recentEntries: recent.data, requestCountLast24h: count.data } };
}

/**
 * ログ由来の 4 区画を並列に照会して状態を返す。reject はしない。
 * query に Error を渡す（照会の実装を得る段階で失敗した: 設定の誤りなど）と、照会せずに全区画を error にする。
 */
export async function loadChatLogSections(
  query: ChatLogQuery | Error,
  now: Date,
): Promise<ChatLogSections> {
  if (query instanceof Error) {
    await logFailure('chatLogQuery', query);
    return {
      recentChats: { state: 'error' },
      noHitChats: { state: 'error' },
      errorChats: { state: 'error' },
      summary: { state: 'error' },
    };
  }

  const listSince = new Date(now.getTime() - LIST_WINDOW_MS);
  const countSince = new Date(now.getTime() - COUNT_WINDOW_MS);

  const [recentChats, noHitChats, errorChats, requestCount] = await Promise.all([
    load('recentChats', () => query.recentChats({ limit: SECTION_LIMIT })),
    load('noHitChats', () => query.noHitChats({ limit: NO_HIT_LIMIT, since: listSince })),
    load('errorChats', () => query.errorChats({ limit: SECTION_LIMIT, since: listSince })),
    load('requestCount24h', () => query.countChats({ since: countSince })),
  ]);

  return {
    recentChats,
    noHitChats,
    errorChats,
    summary: combineSummary(recentChats, requestCount),
  };
}

/** ウィジェットに渡す文言（errorMessage / unavailableMessage）。ok なら両方 null。 */
export function sectionMessages(section: SectionState<unknown>): {
  errorMessage: string | null;
  unavailableMessage: string | null;
} {
  return {
    errorMessage: section.state === 'error' ? CHAT_LOG_ERROR_MESSAGE : null,
    unavailableMessage: section.state === 'unsupported' ? CHAT_LOG_UNAVAILABLE_MESSAGE : null,
  };
}

/** ok ならその data、それ以外は fallback。 */
export function sectionDataOr<T>(section: SectionState<T>, fallback: T): T {
  return section.state === 'ok' ? section.data : fallback;
}
