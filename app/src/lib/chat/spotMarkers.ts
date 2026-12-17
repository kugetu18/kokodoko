// 日本語以外の答えで、候補スポットの名前を登録名のまま出すための目印（[[1]] など）の組み立てと置き換え。
// AI に日本語の登録名を書かせると、字体を変えたり一部を訳したりして名前が崩れる。そこで AI には
// 候補ごとの目印だけを書かせ、サーバーが目印を登録名に 1 文字も変えずに置き換える。
// 画面のピン・地図の名前は日本語のままなので、答えの中の名前と照らし合わせられる。純関数のみ。
import type { QuestionLanguage } from './questionLanguage';
import type { AiSpotMention } from './types';

/**
 * 目印を使う質問の言語か。日本語の質問と、言語を決められなかった質問（「ATM」「授乳室」のような
 * 日本語の来館者の短い語が多い）は、目印を使わない今の答え方のままにする。
 */
export function usesSpotMarkers(language: QuestionLanguage | null): boolean {
  return language !== null && language !== 'ja';
}

/** 候補の順番（1 始まり）の目印。スポットの id や名前は目印に使わない。 */
export function spotMarker(position: number): string {
  return `[[${position}]]`;
}

/** 目印の形（全角の角括弧も含む）。中の数字だけを取り出す。 */
const MARKER = /[[［]{2}\s*(\d{1,3})\s*[\]］]{2}/g;
/** 置き換えの後に残してはいけない、目印らしい文字列（崩れた目印・二重の角括弧）。 */
const MARKER_LIKE = /[[［]{2}[^[\]［］]{0,20}[\]］]{2}|[[［]{2}|[\]］]{2}/g;
const HAS_MARKER_LIKE = /[[［]{2}|[\]］]{2}/;

/**
 * データ（質問・スポット・ナレッジ）の中の二重の角括弧を、間に空白を入れて目印の形でなくする。
 * データの中の文字列が AI にそのまま写され、別の候補の名前に置き換えられるのを防ぐため。
 */
export function neutralizeSpotMarkers(text: string): string {
  return text.replace(/([[［])(?=[[［])/g, '$1 ').replace(/([\]］])(?=[\]］])/g, '$1 ');
}

/** 目印を置き換えた結果。positions は、文に最初に出た順の有効な目印の候補の番号（0 始まり、重複なし）。 */
export interface ResolvedSpotMarkers {
  text: string;
  positions: number[];
}

/**
 * 答えの中の目印を、候補の登録名に置き換え、文に出た目印の順番も返す。names は目印の番号順（1 番目が [[1]]）。
 * - 候補に無い番号の目印と、崩れた目印は取り除く（来館者に目印らしい文字列を見せない）。
 * - 同じ目印が何回出てもよい。目印の無い文（AI が名前を直接書いたもの）はそのまま返る。
 * - 取り除いた跡に残る余分な空白は 1 つにし、句読点の前の空白は消す。
 * 置き換えと順番の取り出しを 1 回の解析で行い、文の名前とピンの並びが食い違わないようにする。
 */
export function resolveSpotMarkers(text: string, names: readonly string[]): ResolvedSpotMarkers {
  // 正しい目印は、いったん仮の印（私用領域の 2 文字で囲んだ番号）にしてから掃除し、最後に登録名を入れる。
  // 登録名を入れた後で掃除すると、名前の中の文字まで消してしまうため。仮の印の文字は、先に文から除く。
  const positions: number[] = [];
  const source = text.replace(/[\uE000\uE001]/g, '');
  const marked = source.replace(MARKER, (_, digits: string) => {
    const index = Number(digits) - 1;
    if (index < 0 || index >= names.length) return '';
    if (!positions.includes(index)) positions.push(index);
    return `\uE000${index}\uE001`;
  });
  // 目印も目印らしい文字列も無い文（日本語の答えや、AI が名前を直接書いた文）は、そのまま返す
  if (marked === text && !HAS_MARKER_LIKE.test(text)) return { text, positions };
  const cleaned = marked
    .replace(MARKER_LIKE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.!?、。，．！？)）])/g, '$1')
    .trim()
    // 置き換えは関数で行う（登録名に $ などが入っていても、置き換えの記法として読まれない）
    .replace(/\uE000(\d+)\uE001/g, (_, index: string) => names[Number(index)]);
  return { text: cleaned, positions };
}

/** 答えの中の目印を、候補の登録名に置き換えた文だけを返す（resolveSpotMarkers の文）。 */
export function replaceSpotMarkers(text: string, names: readonly string[]): string {
  return resolveSpotMarkers(text, names).text;
}

/**
 * 目印を使った答えで、ピンの元になるスポットの並びを作る（画面のピンの番号は、この並びの順）。
 * - 文に有効な目印が 1 つ以上あれば、文に最初に出た目印の順（重複なし）で候補のスポットを並べる。
 *   AI が spots にだけ返したスポットは、その登録名が置き換えた後の文にそのまま出ているときだけ後ろに足す。
 * - 有効な目印が 1 つも無ければ（AI が名前を直接書いた答えや、施設に触れない答え）、AI の spots をそのまま使う。
 * candidates は目印の番号順の候補、nameOf は id から登録名を引く（エリアに無い id は undefined）。
 */
export function spotMentionsFromMarkers(
  resolved: ResolvedSpotMarkers,
  candidates: readonly AiSpotMention[],
  aiSpots: readonly AiSpotMention[],
  nameOf: (id: string) => string | undefined
): AiSpotMention[] {
  if (resolved.positions.length === 0) return [...aiSpots];
  const mentions = resolved.positions.map((index) => ({ id: candidates[index].id, name: candidates[index].name }));
  const seen = new Set(mentions.map((m) => m.id));
  for (const { id } of aiSpots) {
    if (seen.has(id)) continue;
    const name = nameOf(id);
    if (name && resolved.text.includes(name)) {
      seen.add(id);
      mentions.push({ id, name });
    }
  }
  return mentions;
}
