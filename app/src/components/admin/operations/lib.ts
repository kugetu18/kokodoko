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
// 数え方はコードポイント単位。UTF-16 の単位で切ると、絵文字などのサロゲートペアの途中で切れて、
// 壊れた文字が画面や title に出るため。結合した絵文字（肌色・ZWJ つなぎ）の途中で切れることまでは防がない。
const USER_MESSAGE_MAX = 60;

export function truncateUserMessage(text: string | undefined): string {
  if (!text) return '';
  // UTF-16 の長さが上限以下なら、コードポイント数も上限以下なので、配列に分けずにそのまま返す。
  if (text.length <= USER_MESSAGE_MAX) return text;
  const chars = Array.from(text);
  return chars.length > USER_MESSAGE_MAX
    ? `${chars.slice(0, USER_MESSAGE_MAX).join('')}…`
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

/** 「場所が出なかった質問」で、まとまりごとに開いて見せる元の質問の最大件数。 */
export const NO_HIT_ENTRY_LIMIT = 20;

/** 質問文が無い（または空の）ときに、画面に出す文字。 */
export const NO_HIT_NO_MESSAGE_LABEL = '（質問文なし）';

// 3 桁ごとにカンマを入れる。toLocaleString は実行環境の ICU で結果が変わりうるので使わない。
function withThousandsSeparator(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 回数の文（例「12 回」）。人数ではなく回数なので、必ず「回」で終える。 */
export function formatNoHitCount(count: number): string {
  return `${withThousandsSeparator(count)} 回`;
}

/** 質問文を画面に出す形にする。無い・空なら「（質問文なし）」。有ればカギ括弧で囲み、60 文字で切る。 */
export function formatNoHitQuestion(userMessage: string | undefined | null): string {
  if (!userMessage) return NO_HIT_NO_MESSAGE_LABEL;
  return `「${truncateUserMessage(userMessage)}」`;
}

/**
 * まとまりの印（回数つき）。0 回の印は出さない（負の値・数でない値も 0 回と同じ扱い）。
 * 色だけに頼らず、文字で意味を伝える。
 */
export function formatNoHitGroupMarks(counts: {
  fallbackPinCount: number;
  // 場所以外・場所の質問と判定された回数。行には片方だけを渡す（渡さないほうの印は出さない）。
  nonPlaceCount?: number;
  placeCount?: number;
}): string[] {
  const marks: string[] = [];
  if (counts.fallbackPinCount >= 1) {
    marks.push(`案内所などのピン ${formatNoHitCount(counts.fallbackPinCount)}`);
  }
  if (counts.nonPlaceCount !== undefined && counts.nonPlaceCount >= 1) {
    marks.push(`場所以外と判定 ${formatNoHitCount(counts.nonPlaceCount)}`);
  }
  if (counts.placeCount !== undefined && counts.placeCount >= 1) {
    marks.push(`場所と判定 ${formatNoHitCount(counts.placeCount)}`);
  }
  return marks;
}

/**
 * 元の質問 1 件の印（回数なし）。
 * 案内所などのピン: fallbackSpotIdUsed が空でない文字列のとき（まとまりの数え方と同じ条件）。
 */
export function formatNoHitEntryMarks(entry: {
  fallbackSpotIdUsed?: string | null;
}): string[] {
  const marks: string[] = [];
  if (typeof entry.fallbackSpotIdUsed === 'string' && entry.fallbackSpotIdUsed !== '') {
    marks.push('案内所などのピン');
  }
  return marks;
}

/** 「元の質問を見る（n 件）」の見出し。 */
export function formatNoHitEntriesSummary(total: number): string {
  return `元の質問を見る（${withThousandsSeparator(total)} 件）`;
}

/** 元の質問を上限で切ったときの残りの文（例「ほか 3 件」）。残りが無ければ null。 */
export function formatNoHitEntriesRest(total: number, shown: number): string | null {
  const rest = total - shown;
  return rest >= 1 ? `ほか ${withThousandsSeparator(rest)} 件` : null;
}

/** 上位のまとまりに入らなかった分の文（例「ほかに 3 個のまとまり（8 回）」）。残りが無ければ null。 */
export function formatNoHitRest(restGroupCount: number, restCount: number): string | null {
  if (restGroupCount < 1) return null;
  return `ほかに ${withThousandsSeparator(restGroupCount)} 個のまとまり（${formatNoHitCount(restCount)}）`;
}

/** 「場所を聞いていない質問」の閉じた枠の見出し。数は、上限で切る前のまとまりの数。 */
export function formatNoHitNonPlaceSummary(groupCount: number): string {
  return `場所を聞いていない質問（${withThousandsSeparator(groupCount)} 個のまとまり）`;
}

/**
 * 本体に出すまとまりが無く、閉じた枠だけがあるときの文（読み切れているとき）。
 * 枠のまとまりにも場所の質問はまじりうるので、「場所を聞いた質問が無い」とは言わない。
 */
export const NO_HIT_NO_PLACE_MESSAGE =
  '場所を聞いたと判定された回数のほうが多いまとまりは、ありません。';

/** 同じ状態で、読み切れていないときの文。読んでいない記録があるので「ありません」と言い切らない。 */
export const NO_HIT_NO_PLACE_UNREAD_MESSAGE =
  '記録を最後まで読めなかったため、場所を聞いたと判定された回数のほうが多いまとまりがあるかどうか分かりません。';

/** 本体に、行の代わりに出す文。本体に行があるとき、または閉じた枠も無いときは null。 */
export function decideNoHitMainMessage(
  placeGroupCount: number,
  nonPlaceGroupCount: number,
  truncated: boolean,
): string | null {
  if (placeGroupCount > 0 || nonPlaceGroupCount < 1) return null;
  return truncated ? NO_HIT_NO_PLACE_UNREAD_MESSAGE : NO_HIT_NO_PLACE_MESSAGE;
}

/**
 * 読んだ件数が上限に達して、続きがあるときの注意の文。
 * 数は実際に読んだ件数を使う（取得の上限の定数とずれても、画面の数字は事実のまま）。
 * 続きが無ければ null。原因は断定しない（続きがあったことしか分からないため）。
 */
export function formatNoHitTruncatedNotice(truncated: boolean, readCount: number): string | null {
  if (!truncated) return null;
  return `新しい ${withThousandsSeparator(readCount)} 件だけを数えました。回数は実際より少なく出ていることがあります。「場所を聞いていない質問」に分けるかどうかも、実際と変わることがあります。`;
}

/** 1 件も読めないまま続きがある（読み切れなかった）ときの文。「質問はありません」と言い切らない。 */
export const NO_HIT_UNREAD_MESSAGE =
  '記録を最後まで読めなかったため、場所が出なかった質問があるかどうか分かりません。時間をおいて、画面を読み込み直してください。';

/** 0 件で、読み切れている（続きが無い）ときの文。 */
export const NO_HIT_EMPTY_MESSAGE = '過去 7 日に、場所が出なかった質問はありません。';

export type NoHitView =
  | { kind: 'error'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'empty'; message: string }
  | { kind: 'unread'; message: string }
  | { kind: 'list' };

/**
 * ウィジェットの本体に何を出すかを決める。優先順は、障害 → 未設定 → 読み切れず 0 件 → 0 件 → 一覧。
 * 障害の文があれば未設定の文より先に出す。0 件でも続きがある（truncated）なら「ありません」とは言わない。
 */
export function decideNoHitView(input: {
  errorMessage?: string | null;
  unavailableMessage?: string | null;
  entryCount: number;
  truncated: boolean;
}): NoHitView {
  if (input.errorMessage) return { kind: 'error', message: input.errorMessage };
  if (input.unavailableMessage) return { kind: 'unavailable', message: input.unavailableMessage };
  if (input.entryCount === 0) {
    return input.truncated
      ? { kind: 'unread', message: NO_HIT_UNREAD_MESSAGE }
      : { kind: 'empty', message: NO_HIT_EMPTY_MESSAGE };
  }
  return { kind: 'list' };
}

/**
 * 「元の質問を見る」の、読み上げだけに足す文。どのまとまりの一覧か分かるよう、代表の文（60 文字で切ったもの）を入れる。
 */
export function formatNoHitEntriesSummaryHidden(representative: string | null | undefined): string {
  return `：${formatNoHitQuestion(representative)}のまとまり`;
}
