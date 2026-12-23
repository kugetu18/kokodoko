/**
 * 「場所が出なかった質問」を、書き方の違いだけをそろえてまとめ、多い順に並べる（純関数）。
 *
 * まとめ方は完全一致だけにする。同義語の辞書・類似度・AI は使わない。
 *   - 表記をそろえる: NFKC → 小文字 → 句読点・記号・空白・制御文字を除く。
 *     文字（長音「ー」や「々」）と結合文字（濁点・半濁点）と絵文字は消さない。
 *     数字と数字の間の記号は残す（「1-2階」と「12階」、「1.5階」と「15階」、「10:30」と「1030」は別の質問）。
 *     そのとき、同じ意味の書き方（ハイフンの仲間、波ダッシュの仲間など）だけをそろえ、桁区切りのカンマは外す。
 *   - 末尾の「場所」「有無」をたずねる決まり文句（はどこですか・ありますか・を教えて など）だけを外し、
 *     その前の「は」「が」「って」も一緒に外す。決まり文句の無い質問は、末尾の「は」「が」「って」を 1 回だけ外す。
 *     最後に「の場所」を外す。
 *     「いくら」「何時」のように質問の種類を表す語は残す。料金と場所の質問が 1 つにまとまると、
 *     違う困りごとが 1 行に隠れ、件数の順位もゆがむため。
 *   - まとめる単位はエリアごと（「スポットを見直す」のリンクがエリアごとに 1 つに決まるため）。
 *
 * まとまりごとに質問の種類の回数も数え、場所を聞いていない質問が多いまとまりを分けられるようにする。
 * 種類はまとめ方のキーに入れない。同じ質問でも AI の判定がぶれることがあり、キーに入れると 1 つの困りごとが割れるため。
 *
 * 2,000 件ほどを 1 回の画面表示で処理するので、件数にほぼ比例する手間で済むように作る
 * （Map で 1 回なめてまとめ、並べ替えはまとまりの中と、まとまりどうしだけ）。
 */
import type { QuestionKind } from '@/lib/chat/questionKind';
import type { ChatLogEntry } from '@/lib/ops/types';

/** 画面に出すまとまりの数の上限。 */
export const NO_HIT_GROUP_LIMIT = 20;

export interface NoHitGroup {
  /** まとまりを見分ける一意のキー。入力の順に関係なく同じ値になる。 */
  key: string;
  /** まとめた形の文字。質問文が無い・空のまとまりは null。 */
  normalizedText: string | null;
  /** エリアが無い（不明）ときは undefined。 */
  areaId: string | undefined;
  /** 回数（人数ではない）。 */
  count: number;
  /** まとまりの中で最も新しい時刻。 */
  latestAt: Date;
  /** 代表の文。最も多い元の文で、同数なら新しいほう。質問文が無いまとまりは null。切り詰めは画面側で行う。 */
  representative: string | null;
  /** 案内所などのピンを立てた回数（fallbackSpotIdUsed が空でない文字列）。 */
  fallbackPinCount: number;
  /** 質問の種類ごとの回数。種類の記録が無いものは unknown に数える。 */
  kindCounts: Record<QuestionKind, number>;
  /** 元の記録（新しい順）。 */
  entries: ChatLogEntry[];
}

export interface NoHitGroupsPage {
  /** 上位のまとまり（並びは groupNoHitChats と同じ）。 */
  groups: NoHitGroup[];
  /** 上限を超えて出さなかったまとまりの数。 */
  restGroupCount: number;
  /** 出さなかったまとまりの回数の合計。 */
  restCount: number;
}

// 句読点・記号・区切りの空白・制御文字・書式文字（結合用の見えない文字 ZWJ・タグ文字を含む）・肌の色の修飾と、
// 絵文字に付く異体字セレクタ・キーキャップの結合文字。同じ絵文字の表記の違い（❤ と ❤️、👍 と 👍🏽）はそろう。
// 絵文字そのもの（Extended_Pictographic）は記号でも消さない。「🚻はどこ」と「🍴はどこ」は違う困りごとのため。
// 文字（L）・結合文字（M。濁点・半濁点）・数字（N）は残す。異体字セレクタとキーキャップは結合文字の仲間だが、
// 記号を消したあとに残ると、見えない文字だけのキーになるので消す。
const SEPARATORS =
  /(?:(?!\p{Extended_Pictographic})[\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}])+/gu;
// 意味のある文字（文字・数字・絵文字）が 1 つでもあるか。
const HAS_MEANINGFUL_CHAR = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;

// 数字の間の記号を見分けるための、前後 1 文字の判定（サロゲートペアの数字も見られるよう 2 単位分を見る）。
const ENDS_WITH_DIGIT = /\p{Nd}$/u;
const STARTS_WITH_DIGIT = /^\p{Nd}/u;
// 桁区切りのカンマの後ろ（ちょうど 3 桁の数字で、その次は数字でない）。
const THOUSANDS_TAIL = /^[0-9]{3}(?![0-9])/;
// 数字の間の記号から外す、見えない文字（空白・制御文字・書式文字・異体字セレクタ・キーキャップ）。
const INVISIBLE = /[\p{Z}\p{Cc}\p{Cf}\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}]/gu;
// 数字の間に使われた長音「ー」（「1ー2階」）は、ハイフンの書き間違いとみなす。
const PROLONGED_MARK_BETWEEN_DIGITS = /(?<=\p{Nd}) ?ー+ ?(?=\p{Nd})/gu;

// 数字の間で同じ意味になる記号の書き方を 1 つにそろえる（NFKC の後の形）。
// 意味の違う記号（. : - / ~ , ・）は互いに区別し、ここに無い記号はそのまま残す。
const DIGIT_SYMBOL_VARIANTS: ReadonlyMap<string, string> = new Map([
  // ハイフンの仲間とマイナス
  ['\u2010', '-'],
  ['\u2012', '-'],
  ['\u2013', '-'],
  ['\u2014', '-'],
  ['\u2015', '-'],
  ['\u2212', '-'],
  // 波ダッシュの仲間
  ['\u301C', '~'],
  ['\u223C', '~'],
  // 比の記号
  ['\u2236', ':'],
  // 斜線の仲間
  ['\u2215', '/'],
  ['\u2044', '/'],
  // 読点（数字の並びの区切り）
  ['\u3001', ','],
  // 中黒の仲間
  ['\u00B7', '・'],
]);

/**
 * 記号のまとまり（run）を、消すか残すかを決める。数字と数字の間にあれば、同じ意味の書き方にそろえて残す。
 * 桁区切りのカンマ（後ろがちょうど 3 桁）は外して、「1,000」と「1000」を同じにする。
 */
function replaceSeparatorRun(run: string, offset: number, source: string): string {
  const end = offset + run.length;
  const betweenDigits =
    ENDS_WITH_DIGIT.test(source.slice(Math.max(0, offset - 2), offset)) &&
    STARTS_WITH_DIGIT.test(source.slice(end, end + 2));
  if (!betweenDigits) return '';
  let kept = '';
  for (const ch of run.replace(INVISIBLE, '')) kept += DIGIT_SYMBOL_VARIANTS.get(ch) ?? ch;
  if (kept === ',' && THOUSANDS_TAIL.test(source.slice(end, end + 4))) return '';
  return kept;
}

// 末尾の決まり文句。上から順に 1 回ずつだけ試す。
// 繰り返し当てると、語の一部（「ねどこはどこ」の「ねどこ」の「どこ」）まで外してしまうため。
// 「教えて」「ですか」を先に外すので、「〜があるか教えて」「〜はどこか教えて」「〜があるでしょうか」も外れる。
// 末尾の「か」だけを外す決まりは置かない（「いるかはどこ」が「いる」になるため）。
const POLITE_ENDINGS: readonly RegExp[] = [/(?:を)?教えて(?:ください|下さい)?$/, /(?:ですか|でしょうか)$/];
// 場所・有無をたずねる決まり文句。前の「は」「が」「って」も一緒に外す（「トイレがありますか」「トイレってどこ」）。
const PLACE_ENDINGS: readonly RegExp[] = [
  /(?:は|が|って)?(?:どこ|どちら)(?:に|で)?(?:ありますか|あります|あるか|ある|ですか|でしょうか|か)?$/,
  /(?:は|が|って)?(?:ありますか|あります|あるか|ある|ありませんか)$/,
];
// 場所・有無の決まり文句が無い質問の、末尾の「は」「が」「って」（「トイレは？」「トイレって？」）。
// 決まり文句と一緒に外した後には当てない。「まんがはありますか」の「まんが」の「が」まで外さないため。
const TRAILING_PARTICLE = /(?:は|が|って)$/;
// 最後に「の場所」を外す（「トイレの場所は？」「トイレの場所を教えて」を「トイレ」にそろえる）。
const PLACE_WORD = /の場所$/;

// 決まり文句を 1 つ外す。外すと文字・数字・絵文字が残らない（「どこ？」だけの質問など）ときは、外す前の形を使う。
// 絵文字だけが残る場合（「🚻はどこ」→「🚻」）は、意味のある形として外す。
function stripEnding(text: string, ending: RegExp): string {
  const next = text.replace(ending, '');
  return HAS_MEANINGFUL_CHAR.test(next) ? next : text;
}

function stripQuestionEndings(compact: string): string {
  let text = compact;
  for (const ending of POLITE_ENDINGS) text = stripEnding(text, ending);
  const beforePlace = text;
  for (const ending of PLACE_ENDINGS) text = stripEnding(text, ending);
  if (text === beforePlace) text = stripEnding(text, TRAILING_PARTICLE);
  return stripEnding(text, PLACE_WORD);
}

type QuestionKey =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  // 記号だけ（文字・数字・絵文字が無い）の質問。表記をそろえると空になるので、空白をそろえただけの形を使う。
  | { kind: 'symbol'; text: string };

function toQuestionKey(userMessage: string | undefined): QuestionKey {
  const loose = (userMessage ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (loose === '') return { kind: 'none' };
  const compact = loose
    .replace(PROLONGED_MARK_BETWEEN_DIGITS, '-')
    .replace(SEPARATORS, replaceSeparatorRun);
  if (!HAS_MEANINGFUL_CHAR.test(compact)) return { kind: 'symbol', text: loose };
  return { kind: 'text', text: stripQuestionEndings(compact) };
}

/**
 * 質問文をまとめた形にする。質問文が無い・空白だけのときは null。
 * 記号だけ（文字・数字・絵文字が無い）の質問は、空白をそろえただけの形を返す（空の文字列にはしない）。
 */
export function normalizeNoHitQuestion(userMessage: string | undefined): string | null {
  const q = toQuestionKey(userMessage);
  return q.kind === 'none' ? null : q.text;
}

// 読めなかった時刻（Invalid Date）は、いちばん古いものとして扱う。
function timeOf(date: Date): number {
  const t = date.getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

// 文字コードの順で比べる（localeCompare は ICU の版で結果が変わりうるため使わない）。
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// エリアの順。不明（undefined）は最後（先頭の文字で、id のあるエリアより後ろに来るようにする）。
function areaOrder(areaId: string | undefined): string {
  return areaId === undefined ? '1' : `0${areaId}`;
}

function compareAreas(a: string | undefined, b: string | undefined): number {
  return compareStrings(areaOrder(a), areaOrder(b));
}

function compareEntries(a: ChatLogEntry, b: ChatLogEntry): number {
  return timeOf(b.timestamp) - timeOf(a.timestamp) || compareStrings(a.insertId, b.insertId);
}

function compareGroups(a: NoHitGroup, b: NoHitGroup): number {
  return (
    b.count - a.count ||
    timeOf(b.latestAt) - timeOf(a.latestAt) ||
    compareStrings(a.normalizedText ?? '', b.normalizedText ?? '') ||
    compareAreas(a.areaId, b.areaId)
  );
}

interface TextTally {
  count: number;
  latest: number;
}

interface Accumulator {
  key: string;
  question: QuestionKey;
  areaId: string | undefined;
  entries: ChatLogEntry[];
  // 元の文ごとの回数と最新の時刻（代表の文を選ぶため）。
  tallies: Map<string, TextTally>;
  fallbackPinCount: number;
  kindCounts: Record<QuestionKind, number>;
}

// 代表の文: 回数の多い順 → 新しい順 → 文字の順。
function pickRepresentative(tallies: Map<string, TextTally>): string | null {
  let best: string | null = null;
  let bestTally: TextTally = { count: 0, latest: Number.NEGATIVE_INFINITY };
  tallies.forEach((tally, text) => {
    const better =
      best === null ||
      tally.count > bestTally.count ||
      (tally.count === bestTally.count &&
        (tally.latest > bestTally.latest || (tally.latest === bestTally.latest && text < best)));
    if (better) {
      best = text;
      bestTally = tally;
    }
  });
  return best;
}

/**
 * 場所が出なかった質問を、エリアごとに、まとめた形の完全一致でまとめる。
 * 並び: 回数の多い順 → 最新の時刻の新しい順 → まとめた形の文字の順 → エリアの順（不明は最後）。
 * 入力の順を変えても、結果は同じになる。
 */
export function groupNoHitChats(entries: readonly ChatLogEntry[]): NoHitGroup[] {
  const accumulators = new Map<string, Accumulator>();
  for (const entry of entries) {
    // 空文字のエリアは不明と同じに扱う（画面のエリア名の解決と同じ条件）。
    const areaId = entry.areaId ? entry.areaId : undefined;
    const question = toQuestionKey(entry.userMessage);
    // 種類の印を付けた配列を JSON にして、エリアの「不明」と「不明」という名前のエリア、
    // 質問文の無いものと同じ文字の質問、記号だけの質問と普通の質問が、偶然ぶつからないようにする。
    const key = JSON.stringify([
      areaId === undefined ? 'unknown-area' : 'area',
      areaId ?? '',
      question.kind,
      question.kind === 'none' ? '' : question.text,
    ]);
    let acc = accumulators.get(key);
    if (!acc) {
      acc = {
        key,
        question,
        areaId,
        entries: [],
        tallies: new Map(),
        fallbackPinCount: 0,
        kindCounts: { place: 0, info: 0, other: 0, unknown: 0 },
      };
      accumulators.set(key, acc);
    }
    acc.entries.push(entry);
    acc.kindCounts[entry.questionKind ?? 'unknown'] += 1;
    if (typeof entry.fallbackSpotIdUsed === 'string' && entry.fallbackSpotIdUsed !== '') {
      acc.fallbackPinCount += 1;
    }
    if (question.kind !== 'none') {
      // question.kind が none でなければ userMessage は空でない文字列。
      const raw = entry.userMessage as string;
      const time = timeOf(entry.timestamp);
      const tally = acc.tallies.get(raw);
      if (tally) {
        tally.count += 1;
        if (time > tally.latest) tally.latest = time;
      } else {
        acc.tallies.set(raw, { count: 1, latest: time });
      }
    }
  }

  const groups: NoHitGroup[] = [];
  accumulators.forEach((acc) => {
    const sorted = acc.entries.slice().sort(compareEntries);
    groups.push({
      key: acc.key,
      normalizedText: acc.question.kind === 'none' ? null : acc.question.text,
      areaId: acc.areaId,
      count: sorted.length,
      latestAt: sorted[0].timestamp,
      representative: pickRepresentative(acc.tallies),
      fallbackPinCount: acc.fallbackPinCount,
      kindCounts: acc.kindCounts,
      entries: sorted,
    });
  });
  return groups.sort(compareGroups);
}

/** まとまりの中で、場所以外の質問（info と other）と判定された回数。 */
export function countNonPlaceQuestions(group: Pick<NoHitGroup, 'kindCounts'>): number {
  return group.kindCounts.info + group.kindCounts.other;
}

/**
 * まとまりを、本体に出すものと「場所を聞いていない質問」に分ける。それぞれの並びは入力のまま。
 * 場所以外の回数が place より多いまとまりだけを移す。unknown は判定が無いので比べる数に入れず、
 * 同数（すべて unknown の 0 対 0 を含む）は本体に残す。場所の困りごとを見落とさないため。
 * 上位の件数で切る前に使う。切った後に分けると、本体に出るまとまりが上限より少なくなる。
 */
export function splitNoHitGroups(groups: readonly NoHitGroup[]): {
  placeGroups: NoHitGroup[];
  nonPlaceGroups: NoHitGroup[];
} {
  const placeGroups: NoHitGroup[] = [];
  const nonPlaceGroups: NoHitGroup[] = [];
  for (const g of groups) {
    (countNonPlaceQuestions(g) > g.kindCounts.place ? nonPlaceGroups : placeGroups).push(g);
  }
  return { placeGroups, nonPlaceGroups };
}

/** 並べたまとまりを上位 limit 個で切り、残りのまとまりの数と回数の合計を返す。 */
export function takeTopNoHitGroups(
  groups: readonly NoHitGroup[],
  limit: number = NO_HIT_GROUP_LIMIT,
): NoHitGroupsPage {
  const rest = groups.slice(limit);
  let restCount = 0;
  for (const g of rest) restCount += g.count;
  return { groups: groups.slice(0, limit), restGroupCount: rest.length, restCount };
}
