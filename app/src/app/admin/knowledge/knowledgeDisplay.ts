/**
 * ナレッジ一覧（/admin のナレッジ）に出す文字を作る純粋な関数。
 *
 * 画面の部品（.tsx）は試験の対象外なので、整形はここに置いて試験する。
 */

// 日本時間で固定する。一覧はサーバーでも描画してからブラウザーで描画し直すので、実行環境のタイムゾーンで
// 整形すると、サーバー（UTC）とブラウザー（日本時間）で同じ日時が違う文字になり、描画の食い違いになる。
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  // hour12: false だと、ICU の版によって 0 時が「24」になるため h23 を明示する。
  hourCycle: 'h23',
  timeZone: 'Asia/Tokyo',
});

// 日時として扱えない値のときに出す文字。formatToParts は例外を投げて一覧全体が描けなくなるので、先に分ける。
const INVALID_DATE_TEXT = 'NaN-NaN-NaN NaN:NaN';

/** 登録日時（エポックミリ秒）を、日本時間の「YYYY-MM-DD HH:mm」にする。 */
export function formatCreatedAt(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return INVALID_DATE_TEXT;
  // 区切りの文字はロケールの実装で変わりうるので、部品を取り出して組み立てる。
  const parts = Object.fromEntries(
    DATE_TIME_FORMATTER.formatToParts(d).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
