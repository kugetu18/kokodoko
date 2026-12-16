/**
 * 運用モニタリング画面の共有ユーティリティ。
 *
 * timestamp / userMessage / areaId 解決など、最近の質問・場所が出なかった質問・エラーになった質問の各ウィジェットで共通する小さな整形関数を集約。
 */

import { areaSpotsPath } from '@/lib/adminPaths';

// JST 固定で MM/DD HH:mm 表示。運用者は国内想定のためタイムゾーン切替は不要。
// 過去 7 日のログを混在表示するため、日付が無いと「だいぶ前の事件」と気付けない問題があった
// （HH:mm だけだと別日の同時刻と区別できない）。MM/DD を付けて日跨ぎを明示する。
const DATETIME_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  // 古い ICU で hour12: false だと 0 時が「24」と表示されるため h23 を明示する。
  hourCycle: 'h23',
  timeZone: 'Asia/Tokyo',
});

export function formatDateTime(date: Date): string {
  // ja-JP の DateTimeFormat は既定で「MM/DD HH:mm」を返すが、ロケール実装差で
  // 区切りが「-」になるケースを避けるため、formatToParts で組み立てる。
  const parts = DATETIME_FORMATTER.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`;
}

// 来館者の質問文には個人情報が含まれ得るため、一覧には先頭 60 文字までしか出さない。
const USER_MESSAGE_MAX = 60;

export function truncateUserMessage(text: string | undefined): string {
  if (!text) return '';
  return text.length > USER_MESSAGE_MAX
    ? `${text.slice(0, USER_MESSAGE_MAX)}…`
    : text;
}

/**
 * areaId → エリア名の解決。未取得 / 未存在の areaId は「不明」を返す。
 * chat.failed では areaId 自体が undefined のことがあるためその扱いも含めて統一する。
 */
export function resolveAreaName(
  areaId: string | undefined,
  areaNameMap: ReadonlyMap<string, string>
): string {
  if (!areaId) return '不明';
  return areaNameMap.get(areaId) ?? '不明';
}

/**
 * 場所が出なかった質問の行から、エリアの編集画面（スポットの配置の節）へのリンク先。
 * エリアが取れない・エリアの一覧に無い（画面に「不明」と出る）行は null（リンクを付けない）。
 * 「リンクを付ける ⇔ エリア名が出る」を保つため、条件は resolveAreaName と同じにする。
 */
export function noHitAreaHref(
  areaId: string | undefined,
  areaNameMap: ReadonlyMap<string, string>
): string | null {
  if (!areaId || !areaNameMap.has(areaId)) return null;
  return areaSpotsPath(areaId);
}
