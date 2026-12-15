/**
 * チャットの切り替え（期限つきのオン）と 1 日の上限（全体と来館者 1 人ごと）の決まり。
 *
 * 判定の決まりはここ 1 か所にだけ書き、memory と Firestore の両実装には持たせない。
 * ここの関数はすべて純粋（ログを出さない・Date.now() を呼ばない・外の状態を変えない）。
 * Firestore のトランザクションは競合のたびに change を呼び直すため、純粋でないと結果がずれる。
 * 現在時刻は呼び出し側が 1 回だけ取って now（ミリ秒）として渡す。
 *
 * 閉じる側に倒す：文書が無い・形がおかしい値は、どれも「受け付けない」にする。
 */
import type {
  ChatControlChange,
  ChatControlRecord,
  RawChatControlRecord,
  RawVisitorUsageRecord,
} from '@/lib/data/types';

/** オンにしてから自動でオフになるまでの長さ（3 時間）。切り忘れても半日は続かない長さ。 */
export const CHAT_ENABLE_DURATION_MS = 3 * 60 * 60 * 1000;

/**
 * 1 日に受け付ける質問の数の既定値（全利用者の合計）。文書に dailyLimit が無いときに使う。
 * 仮の値で、1 問あたりの AI の費用が分かってから見直す。
 */
export const DEFAULT_CHAT_DAILY_LIMIT = 200;

/** 「1 日」を区切るタイムゾーン。コンテナの TZ は設定されていないので、必ず明示して計算する。 */
export const CHAT_TIME_ZONE = 'Asia/Tokyo';

/** 日本時間と協定世界時の差。日本には夏時間が無いので、常に 9 時間で固定してよい。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 1 日の長さ（ミリ秒）。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 日本時間の年・月・日を 2 桁ずつの部品で取り出すための書式。作るのが重いので 1 回だけ作る。 */
const jstDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CHAT_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 受け付けない理由（上限以外）。missing＝文書や期限が無い、disabled＝オフにされた、expired＝期限切れ、invalid＝形がおかしい（受付の日付が今日より新しいときも含む）。 */
export type ChatClosedReason = 'missing' | 'disabled' | 'expired' | 'invalid';

/** now の時点の、日本時間の日付（YYYY-MM-DD）。 */
export function toJstDate(now: number): string {
  // 地域ごとの並び順に頼らないよう、部品に分けてから並べる。
  const parts = Object.fromEntries(jstDateFormatter.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** now の次の日本時間 0 時の時刻（ミリ秒）。now がちょうど 0 時なら、その 24 時間後。 */
export function nextJstMidnight(now: number): number {
  // 日本時間に直した時刻で次の日の 0 時を求め、協定世界時に戻す。
  const jstNow = now + JST_OFFSET_MS;
  return (Math.floor(jstNow / DAY_MS) + 1) * DAY_MS - JST_OFFSET_MS;
}

/** now から次の日本時間 0 時までの秒数（切り上げ。最小 1 秒）。上限に達したときの Retry-After に使う。 */
export function secondsUntilNextJstMidnight(now: number): number {
  return Math.max(1, Math.ceil((nextJstMidnight(now) - now) / 1000));
}

/** 0 以上の整数か（NaN・Infinity・小数・負・数値以外は false）。 */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** 表示用の時刻。有限の数値でなければ null（表示しないだけで、判定には使わない）。 */
function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 期限の読み取り結果。オンなら期限、オフなら理由。 */
type EnabledState = { on: true; enabledUntil: number } | { on: false; reason: ChatClosedReason };

/** enabledUntil から、now の時点でオンかを決める。期限ちょうど（now === enabledUntil）はオフ。 */
function readEnabled(record: RawChatControlRecord | null, now: number): EnabledState {
  const value = record?.enabledUntil;
  // 文書が無い・項目が無い（一度もオンにしていない）。
  if (value === undefined) return { on: false, reason: 'missing' };
  // 有限の数値でなければ形がおかしい。
  if (typeof value !== 'number' || !Number.isFinite(value)) return { on: false, reason: 'invalid' };
  // オフにする操作は 0 を書くので、0 は「オフにされた」として見分ける。
  if (value === 0) return { on: false, reason: 'disabled' };
  if (value <= now) return { on: false, reason: 'expired' };
  return { on: true, enabledUntil: value };
}

/** 今日の受付数と上限。形がおかしいときは null。 */
type Usage = { usageCount: number; dailyLimit: number } | null;

/** YYYY-MM-DD の形で、暦にある日付か（2026-02-30 や 2026-13-01 は false）。 */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  // 協定世界時の日付に組み立て直し、年・月・日がずれなければ暦にある日付。
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * 文書の usageDate・usageCount から今日の数を読む（全体の文書と来館者の文書で共通）。
 * usageDate が無いか前の日なら 0 とみなし、usageCount は見ない（前の日の文書の削除が遅れても誤らないため）。
 * 形がおかしいとき・usageDate が今日より新しいときは null（閉じる側に倒す）。
 * 新しい日付を断るのは、日本時間の 0 時をまたいでトランザクションがやり直されたとき、古い日の判定で
 * 新しい日の数を 0 とみなし、古い日付と 1 で上書きしてしまうのを防ぐため（その後の要求がまた 1 から数え、
 * その日の合計が上限を超えうる）。
 */
function readTodayCount(record: Record<string, unknown> | null, today: string): number | null {
  // 日付が無い（一度も受け付けていない）なら、今日の数は 0。
  const usageDate = record?.usageDate;
  if (usageDate === undefined) return 0;
  // 日付が文字列でない・YYYY-MM-DD の暦にある日付でないのは形がおかしい。
  if (typeof usageDate !== 'string' || !isCalendarDate(usageDate)) return null;
  // YYYY-MM-DD どうしは文字列の大小が日付の前後と一致する。今日より新しい日付は書かずに断る。
  if (usageDate > today) return null;
  // 前の日の数なら、今日の数は 0。
  if (usageDate < today) return 0;

  // 今日の数のときだけ usageCount を見る。0 以上の整数でなければ形がおかしい。
  const usageCount = record?.usageCount;
  return isNonNegativeInteger(usageCount) ? usageCount : null;
}

/** 今日の受付数と上限を読む。usageDate が前の日なら数は 0 とみなし、usageCount は見ない。今日より新しい日付は形の異常と同じ扱い。 */
function readUsage(record: RawChatControlRecord | null, today: string): Usage {
  // 上限は文書の値を優先し、無ければ既定値。あるのに 0 以上の整数でなければ形がおかしい。
  const rawLimit = record?.dailyLimit;
  if (rawLimit !== undefined && !isNonNegativeInteger(rawLimit)) return null;
  const dailyLimit = rawLimit ?? DEFAULT_CHAT_DAILY_LIMIT;

  const usageCount = readTodayCount(record, today);
  return usageCount === null ? null : { usageCount, dailyLimit };
}

/** 受け付けの可否の判定結果。 */
export type ChatControlEvaluation =
  | { status: 'open'; today: string; enabledUntil: number; usageCount: number; dailyLimit: number }
  | { status: 'daily_limit'; today: string; enabledUntil: number; usageCount: number; dailyLimit: number }
  | { status: 'closed'; today: string; reason: ChatClosedReason };

/**
 * 文書と now から、受け付けの可否を決める。
 * 順番：① 期限（無い・おかしい・オフ・切れ）→ ② 今日の数と上限の形 → ③ 上限との比較。
 */
export function evaluateChatControl(record: RawChatControlRecord | null, now: number): ChatControlEvaluation {
  const today = toJstDate(now);
  // ① 期限を見る。オンでなければ、数の形は見ずにその理由で閉じる。
  const enabled = readEnabled(record, now);
  if (!enabled.on) return { status: 'closed', today, reason: enabled.reason };
  // ② 数と上限の形がおかしければ閉じる。
  const usage = readUsage(record, today);
  if (!usage) return { status: 'closed', today, reason: 'invalid' };
  // ③ 上限ちょうどに達していたら受け付けない（上限 0 は常に受け付けない）。
  const status = usage.usageCount >= usage.dailyLimit ? 'daily_limit' : 'open';
  return { status, today, enabledUntil: enabled.enabledUntil, ...usage };
}

/** 受け付けを試みた結果。admitted が true のときだけ AI を呼んでよい。 */
export type ChatAdmission =
  | {
      admitted: true;
      usageDate: string;
      usageCount: number;
      dailyLimit: number;
      enabledUntil: number;
      /** 来館者の今日の数（この質問を含む）。来館者ごとの上限を使わないときは null。 */
      visitorUsageCount: number | null;
    }
  | {
      admitted: false;
      /** daily_limit＝全体の 1 日の上限、visitor_daily_limit＝来館者 1 人の 1 日の上限。 */
      reason: 'daily_limit' | 'visitor_daily_limit';
      /** 上限に達した側（全体か来館者）の今日の数と上限。 */
      usageCount: number;
      dailyLimit: number;
      /** 次の日本時間 0 時までの秒数。 */
      retryAfterSeconds: number;
    }
  | { admitted: false; reason: ChatClosedReason };

/**
 * 来館者の文書が要るか（受け付けの判定で来館者の数を見るところまで進むか）。
 * 全体がオフ・期限切れ・形の異常なら、その時点で断るので来館者の文書は読まない。
 */
export function needsVisitorUsage(now: number): (current: RawChatControlRecord | null) => boolean {
  return (current) => evaluateChatControl(current, now).status !== 'closed';
}

/**
 * 受け付けを試みる change。visitorDailyLimit が 1 以上なら、来館者の文書も同じトランザクションで見て書く。
 * 順番：① 全体がオフ・期限切れ・形の異常 → 断る ② 来館者の上限 → 断る ③ 全体の上限 → 断る ④ 受け付ける。
 * 受け付けるときだけ、全体の usageDate・usageCount と、来館者の usageDate・usageCount・expireAt を書く
 * （日が変わっていれば 1 から、同じ日なら +1）。断るときは何も書かない。
 * 来館者の文書の形がおかしいとき・usageDate が今日より新しいときは、全体の文書と同じく閉じる側（invalid）に倒す。
 * visitorDailyLimit が 1 以上なのに来館者の文書が渡されない（undefined）のは呼び出しの誤りなので、例外にする。
 */
export function admitChatChange(
  now: number,
  visitorDailyLimit = 0,
): (
  current: RawChatControlRecord | null,
  visitor?: RawVisitorUsageRecord | null,
) => ChatControlChange<ChatAdmission> {
  return (current, visitor) => {
    const evaluation = evaluateChatControl(current, now);
    // ① オフ・期限切れ・形の異常：理由だけを返し、書かない。
    if (evaluation.status === 'closed') return { result: { admitted: false, reason: evaluation.reason } };
    const { today, usageCount, dailyLimit, enabledUntil } = evaluation;

    // ② 来館者の上限を見る（使うときだけ）。上限に達していたら書かずに断る。
    let visitorUsageCount: number | null = null;
    if (visitorDailyLimit > 0) {
      if (visitor === undefined) throw new Error('来館者の上限を使うのに、来館者の文書が渡されていません。');
      visitorUsageCount = readTodayCount(visitor, today);
      if (visitorUsageCount === null) return { result: { admitted: false, reason: 'invalid' } };
      if (visitorUsageCount >= visitorDailyLimit) {
        return {
          result: {
            admitted: false,
            reason: 'visitor_daily_limit',
            usageCount: visitorUsageCount,
            dailyLimit: visitorDailyLimit,
            retryAfterSeconds: secondsUntilNextJstMidnight(now),
          },
        };
      }
    }

    // ③ 全体の上限に達している：書かずに、次の 0 時までの秒数を添えて断る。
    if (evaluation.status === 'daily_limit') {
      return {
        result: {
          admitted: false,
          reason: 'daily_limit',
          usageCount,
          dailyLimit,
          retryAfterSeconds: secondsUntilNextJstMidnight(now),
        },
      };
    }

    // ④ 受け付ける：今日の日付と 1 つ増やした数を書く。来館者の文書には自動削除の時刻（次の 0 時）も書く。
    const next = usageCount + 1;
    const nextVisitor = visitorUsageCount === null ? null : visitorUsageCount + 1;
    return {
      write: { usageDate: today, usageCount: next },
      ...(nextVisitor === null
        ? {}
        : { visitorWrite: { usageDate: today, usageCount: nextVisitor, expireAt: new Date(nextJstMidnight(now)) } }),
      result: {
        admitted: true,
        usageDate: today,
        usageCount: next,
        dailyLimit,
        enabledUntil,
        visitorUsageCount: nextVisitor,
      },
    };
  };
}

/** 管理画面に出す今の状態。 */
export interface ChatControlView {
  /** 今日の日付（日本時間の YYYY-MM-DD）。 */
  today: string;
  /** open のときだけ受け付ける。daily_limit はオン中だが今日の上限に達している。 */
  status: ChatControlEvaluation['status'];
  /** status が closed のときの理由。それ以外は null。 */
  closedReason: ChatClosedReason | null;
  /** オン中（期限内）のときの期限。オフなら null。 */
  enabledUntil: number | null;
  /** 最後にオンにした時刻・最後に切り替えた時刻。無い・おかしいときは null。 */
  enabledAt: number | null;
  updatedAt: number | null;
  /** 今日の受付数と上限。オフでも形が正しければ出す。形がおかしいときは null。 */
  usageCount: number | null;
  dailyLimit: number | null;
}

/** 文書と now から、管理画面に出す状態を作る。 */
export function toChatControlView(record: RawChatControlRecord | null, now: number): ChatControlView {
  const evaluation = evaluateChatControl(record, now);
  // 今日の数は、オフのときも表示できるよう、期限とは別に読む。
  const usage = readUsage(record, evaluation.today);
  return {
    today: evaluation.today,
    status: evaluation.status,
    closedReason: evaluation.status === 'closed' ? evaluation.reason : null,
    enabledUntil: evaluation.status === 'closed' ? null : evaluation.enabledUntil,
    enabledAt: finiteOrNull(record?.enabledAt),
    updatedAt: finiteOrNull(record?.updatedAt),
    usageCount: usage?.usageCount ?? null,
    dailyLimit: usage?.dailyLimit ?? null,
  };
}

/** 書いた後の状態を表示用に作る change を組み立てる（書く項目を今の文書に重ねて見せる）。 */
function switchChange(
  now: number,
  write: ChatControlRecord,
): (current: RawChatControlRecord | null) => ChatControlChange<ChatControlView> {
  return (current) => ({ write, result: toChatControlView({ ...current, ...write }, now) });
}

/**
 * オンにする change。期限を「今から CHAT_ENABLE_DURATION_MS 後」に置く（オン中に呼べば置き直し＝延長）。
 * 今日の数（usageDate・usageCount）は変えない。
 */
export function enableChatChange(
  now: number,
): (current: RawChatControlRecord | null) => ChatControlChange<ChatControlView> {
  return switchChange(now, { enabledUntil: now + CHAT_ENABLE_DURATION_MS, enabledAt: now, updatedAt: now });
}

/** オフにする change。enabledUntil に 0 を書く（項目は消さない）。今日の数は変えない。 */
export function disableChatChange(
  now: number,
): (current: RawChatControlRecord | null) => ChatControlChange<ChatControlView> {
  return switchChange(now, { enabledUntil: 0, updatedAt: now });
}
