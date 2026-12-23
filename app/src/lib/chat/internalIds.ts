// 来館者に見せる文から、スポットの内部の番号（id）を取り除く純関数。
// AI には候補や案内窓口の id を渡しているので、答えの文に id を書いてしまうことがある（どの言語の答えでも起こりうる）。
// 番号の形は決め打ちせず、エリアにある id と完全に同じ文字列だけを対象にする。

/** 英数字・ハイフン・下線の並び（id になりうる語）。語ごとに照らすので、長い語の一部だけが当たることは無い。 */
const TOKEN = /[A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*/g;
/** id だけが入った括弧（「(sp-1)」「（id: sp-1）」）。 */
const BRACKETED = /[ \t]*[(（[［]\s*(?:id\s*[:=：]?\s*)?([A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*)\s*[)）\]］]/gi;

/**
 * id とみなす文字列か。アプリが作る id は「接頭辞_英数字」の形。「cafe」「17」「2F」のような、文にふつうに出る語や数字が
 * id でも書き換えないよう、英字と区切りの記号の両方があるものに限る。
 */
function looksLikeId(id: string): boolean {
  return /[A-Za-z]/.test(id) && /[_-]/.test(id);
}

const URL_CHARS = "[A-Za-z0-9\\-._~:/?#@!$&'()*+,;=%[\\]]";
/**
 * URL（https:// の形と、example.jp/… のように始まりを省いた形）とメールアドレス。
 * 日本語の文に続けて書かれても、URL に使えない字（かな・漢字など）の前で終わる。
 */
const LINK = new RegExp(
  [
    `(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9+.-]{0,20}://${URL_CHARS}+`,
    `(?<![A-Za-z0-9.-])(?:[A-Za-z0-9-]{1,63}\\.){1,10}[A-Za-z]{2,24}/${URL_CHARS}*`,
    '(?<![\\w.+-])[\\w.+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\\.){1,10}[A-Za-z]{2,24}',
  ].join('|'),
  'g'
);

/** 文の中の位置が、URL やメールアドレスの中かを調べる関数を作る（中の id を変えるとリンクが開けなくなるため）。 */
function linkChecker(text: string): (index: number) => boolean {
  const spans = [...text.matchAll(LINK)].map((m) => [m.index, m.index + m[0].length] as const);
  return (index) => spans.some(([start, end]) => start <= index && index < end);
}

/** 文の中の id を数える（評価の採点用）。URL やメールアドレスの中の id は数えない。 */
export function countInternalIds(text: string, ids: { has(id: string): boolean }): number {
  const inLink = linkChecker(text);
  return [...text.matchAll(TOKEN)].filter((m) => looksLikeId(m[0]) && ids.has(m[0]) && !inLink(m.index)).length;
}

/**
 * 文の中の id を、そのスポットの登録名に置き換える（消すだけだと「- (Information Center)」のような文が残るため）。
 * 名前が文にもうあるときの括弧の中の id と、名前のすぐ横の id、登録名の分からない id は取り除く。
 * URL やメールアドレスの中の id は変えない。
 * names は id → 登録名（名前の分からない id は undefined で入れる）。id の無い文はそのまま返る。
 */
export function replaceInternalIds(text: string, names: ReadonlyMap<string, string | undefined>): string {
  if (countInternalIds(text, names) === 0) return text;
  const isId = (token: string) => looksLikeId(token) && names.has(token);
  // 括弧の中の id。文にもう名前があれば括弧ごと取り除き、無ければ括弧の中を名前にする
  const inLink = linkChecker(text);
  const withoutBrackets = text.replace(BRACKETED, (match: string, token: string, offset: number) => {
    if (!isId(token) || inLink(offset + match.lastIndexOf(token))) return match;
    const name = names.get(token);
    return name === undefined || text.includes(name) ? '' : match.replace(/(?:id\s*[:=：]?\s*)?[A-Za-z0-9][\w-]*/i, () => name);
  });
  // 括弧を直して位置がずれているので、リンクの位置を調べ直す
  const inRemainingLink = linkChecker(withoutBrackets);
  return withoutBrackets
    .replace(
      /([ \t]*)(?:\bid\s*[:=：]\s*)?([A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*)/gi,
      (match: string, space: string, token: string, offset: number, whole: string) => {
        if (!isId(token) || inRemainingLink(offset + match.length - token.length)) return match;
        const name = names.get(token);
        if (name === undefined) return '';
        const beside =
          whole.slice(0, offset).trimEnd().endsWith(name) ||
          whole.slice(offset + match.length).replace(/^[\s:：]+/, '').startsWith(name);
        return beside ? '' : `${space}${name}`;
      }
    )
    .trim();
}
