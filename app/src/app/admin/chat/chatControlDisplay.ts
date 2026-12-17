/**
 * チャットの切り替え画面（/admin/chat）に出す文言を、今の状態から作る純粋な関数。
 *
 * 画面の部品（.tsx）は試験の対象外なので、表示の分岐はここに集めて試験する。
 * 時刻は日本時間で表示する（運用する人が国内にいる前提。日付の区切りも日本時間の 0 時）。
 */
import { CHAT_ENABLE_DURATION_MS, CHAT_TIME_ZONE, type ChatControlView } from '@/lib/chatControl/policy';

/** 時刻を「2026/12/11 14:30」の形にする書式。日本時間で固定する。 */
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: CHAT_TIME_ZONE,
});

/** 1 時間（ミリ秒）。オンにする長さを「3 時間」のように書くために使う。 */
const HOUR_MS = 60 * 60 * 1000;

/** 時刻が無いときに出す記号。 */
const NO_VALUE = '—';

/** 画面の見出しの色分け。on＝受付中、paused＝オン中だが上限で止まっている、off＝オフ。 */
export type ChatControlTone = 'on' | 'paused' | 'off';

/** 画面に出す文言のまとまり。 */
export interface ChatControlDisplay {
  /** 状態の見出し（例：「オン（受付中）」）。 */
  headline: string;
  tone: ChatControlTone;
  /** 状態の補足（オフの理由、期限の時刻など）。 */
  detail: string;
  /** 今日の受付数と上限（例：「5 / 200 問」）。 */
  usage: string;
  /** 今日の日付（日本時間）。 */
  today: string;
  /** 最後の操作（例：「2026/12/18 10:00 にオンにしました」）。操作の記録が無ければ記号。 */
  lastAction: string;
}

/** 時刻を日本時間の文字列にする。無ければ記号。 */
export function formatJstDateTime(ms: number | null): string {
  return ms === null ? NO_VALUE : DATE_TIME_FORMATTER.format(ms);
}

/** オンにするボタンに書く長さ（例：「3 時間」）。期限の長さの定数から作り、定数と表示がずれないようにする。 */
export function enableDurationLabel(): string {
  return `${CHAT_ENABLE_DURATION_MS / HOUR_MS} 時間`;
}

/**
 * 最後の操作を一文にする。
 * オンにすると enabledAt と updatedAt に同じ時刻が入り、手動でオフにすると updatedAt だけが新しくなる。
 * 期限による自動オフでは、どちらも変わらない（なので期限切れの後は、最後にオンにした操作が出る）。
 * よって updatedAt が enabledAt と同じならオン、違えば（enabledAt が無い場合も含め）オフの操作とみなす。
 */
function describeLastAction(enabledAt: number | null, updatedAt: number | null): string {
  if (updatedAt === null) return NO_VALUE;
  const verb = updatedAt === enabledAt ? 'オンにしました' : 'オフにしました';
  return `${formatJstDateTime(updatedAt)} に${verb}`;
}

/** オフのときの理由の説明。どの理由でも、来館者のチャットはオフとして扱われる。 */
const CLOSED_REASON_TEXT: Record<NonNullable<ChatControlView['closedReason']>, string> = {
  missing: 'まだ一度もオンにしていません。',
  disabled: '管理画面でオフにしました。',
  expired: 'オンにしてからの期限が過ぎたため、自動的にオフになりました。',
  invalid: '保存されている設定の形が正しくないため、オフとして扱っています。開発の担当者に連絡してください（確認する場所: Firestore の chatControl の文書）。',
};

/** 今の状態から、画面に出す文言を作る。 */
export function describeChatControl(view: ChatControlView): ChatControlDisplay {
  // 状態ごとの見出しと補足。オン中は期限の時刻、オフは理由を出す。
  const { headline, tone, detail } =
    view.status === 'open'
      ? { headline: 'オン（受付中）', tone: 'on' as const, detail: `${formatJstDateTime(view.enabledUntil)} に自動的にオフになります。` }
      : view.status === 'daily_limit'
        ? {
            headline: 'オン（今日の上限に達したため受付停止中）',
            tone: 'paused' as const,
            detail: `日本時間の 0 時に受付数が 0 に戻ります。期限は ${formatJstDateTime(view.enabledUntil)} です。`,
          }
        : { headline: 'オフ', tone: 'off' as const, detail: CLOSED_REASON_TEXT[view.closedReason ?? 'invalid'] };

  // 受付数と上限。形がおかしくて読めないときは、そのことを出す。
  const usage =
    view.usageCount === null || view.dailyLimit === null
      ? '読めません（値の形が正しくありません）'
      : `${view.usageCount} / ${view.dailyLimit} 問`;

  return {
    headline,
    tone,
    detail,
    usage,
    today: view.today,
    lastAction: describeLastAction(view.enabledAt, view.updatedAt),
  };
}

/** 状態を読めなかったときに出す文言。読めないときもチャットはオフとして扱われる。 */
export const READ_FAILED_MESSAGE = '状態を読めませんでした。チャットはオフとして扱われます。時間をおいて再読み込みしてください。';
