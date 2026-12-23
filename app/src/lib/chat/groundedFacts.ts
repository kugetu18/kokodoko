// 答えの中の時刻・金額・「無料」・距離を取り出し、AI に渡したデータに同じ値があるかを確かめる純関数。
// 指示文で「書いていない時間・料金は答えない」と決めても、AI が守らないことがあるため、答えを返す前にコードで確かめる。
// 評価の採点も同じ関数で数える（本番の判定と評価の数え方を食い違わせないため）。
// 拾えないもの: 数字を使わない作り話、日付や年齢、計算して出した値の元（2 人分の合計など）、
// 別の事柄の同じ値（駐車場の 500 円を、入園料の 500 円と答えたとき）、日英中韓のほかの言語の言い方。
import type { FactCheckMode } from './constants';
import { isFallbackAnswer } from './pins';
import { DEFAULT_FALLBACK_MESSAGE } from './prompts';
import type { QuestionLanguage } from './questionLanguage';

/** 取り出す事柄の種類。distance は評価で数えるだけで、答えの差し替えには使わない。 */
export const FACT_KINDS = ['time', 'price', 'free', 'distance'] as const;
export type FactKind = (typeof FACT_KINDS)[number];
/** データに無ければ、その文を答えから外す種類。 */
export const REPLACED_FACT_KINDS = ['time', 'price', 'free'] as const satisfies readonly FactKind[];

/** 取り出した 1 つの値。keys のどれか 1 つがデータにあれば、データにある値とみなす（「5時」は 5:00 と 17:00 の両方）。 */
export interface Fact {
  kind: FactKind;
  keys: readonly string[];
}

/** データにある値の集まり（種類ごと）。 */
export type FactSource = Readonly<Record<FactKind, ReadonlySet<string>>>;

// ---- 文字のそろえ方 ----

/**
 * 丸数字・括弧つき数字など、番号の記号。全角・半角をそろえるとふつうの数字になり、「①円形劇場」が「1円」、
 * 「①時計塔」が「1時」と読めてしまうので、そろえる前に空白にする。
 */
const NUMBER_SYMBOLS = /[\u2460-\u249B\u24EA\u24F5-\u24FF\u2776-\u2793\u3251-\u325F\u32B1-\u32BF]/g;
const KANJI_DIGITS: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 時・円・分の前の漢数字。「一時」は「一時的に」などの言い方が多いので、午前・午後が付くときだけ数字とみなす。 */
const KANJI_NUMBER = /(?<![\d〇一二三四五六七八九十百千万])(?!(?<!午前|午後)一時)[〇一二三四五六七八九十百千万]+(?=\s*[時円分])/g;

/** 漢数字（万まで）を数にする。「千」「百」のように頭の数が無ければ 1 とみなす。 */
function parseKanjiNumber(text: string): number {
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  for (const ch of text) {
    if (ch in KANJI_DIGITS) {
      digit = (digit ?? 0) * 10 + KANJI_DIGITS[ch];
    } else if (ch === '万') {
      total += (section + (digit ?? 0) || 1) * 10_000;
      section = 0;
      digit = null;
    } else {
      section += (digit ?? 1) * (ch === '十' ? 10 : ch === '百' ? 100 : 1000);
      digit = null;
    }
  }
  return total + section + (digit ?? 0);
}

/** 値を読む前に、番号の記号・全角と半角・桁区切り・範囲の記号・漢数字をそろえる。 */
function normalizeForFacts(text: string): string {
  return text
    .replace(NUMBER_SYMBOLS, ' ')
    .normalize('NFKC')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/[\u301C\u223C]/g, '~')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(KANJI_NUMBER, (n) => String(parseKanjiNumber(n)));
}

// ---- 値の読み取り ----

const AM_WORDS = '午前|上午|早上|早晨|清晨|凌晨|朝|오전|새벽|아침';
const PM_WORDS = '午後|下午|中午|夕方|傍晚|오후|저녁';
/** 夜を表す語。12 時は 0:00 を指すことが多いので、午前・午後の決まらない時刻とみなす。 */
const NIGHT_WORDS = '晚上|夜|밤';
const MERIDIEM = `(${AM_WORDS}|${PM_WORDS}|${NIGHT_WORDS})?\\s*`;
const AM = new RegExp(`^(?:${AM_WORDS}|a)$`, 'i');
const NIGHT = new RegExp(`^(?:${NIGHT_WORDS})$`);

/** 「時」「시」の後ろに続くと、時刻ではない語になる字（5時間・時計塔・시간・시설 など）。 */
const JA_HOUR = '時(?![間計代期点刻差折])';
const KO_HOUR = '시(?!간|설|즌|내|작|스|민|도)';
const ZH_HOUR = '[点點]';
/** 通貨ごとの単位の書き方（各言語）。後ろに続くと金額でない語になる字は除く（円形・원형・원하시는 など）。 */
const CURRENCY_UNITS = {
  jpy: '¥|円(?![形柱卓周筒盤滑錐弧陣熟満])|日元|日圓|日币|日幣|엔(?!진|터|딩|젤)|yen\\b|jpy\\b',
  usd: '\\$|ドル|달러|美元|美金|dollars?\\b|usd\\b',
  krw: '₩|원(?!형|래|숭|두|본|통|하|산|목)|ウォン|韩元|韓元|韩币|韓幣|won\\b|krw\\b',
  eur: '€|ユーロ|유로|欧元|歐元|euros?\\b|eur\\b',
} as const;
type Currency = keyof typeof CURRENCY_UNITS;
const CURRENCIES = Object.keys(CURRENCY_UNITS) as Currency[];
const CURRENCY_PATTERNS = CURRENCIES.map((c) => [c, new RegExp(`^(?:${CURRENCY_UNITS[c]})`, 'i')] as const);
/**
 * どの通貨か決めきれない単位。「元」「块」は中国語でどの国のお金にも使われ、「圓」「圆」は円の旧字でも元の正式な字でもある。
 * 正しい答えを誤って外さないよう、どの通貨の可能性も残し、数値が同じなら合うとみなす。
 */
const AMBIGUOUS_UNITS = '元(?![町々気祖旦来])|块|圓|圆';
const CURRENCY = `(${Object.values(CURRENCY_UNITS).join('|')}|${AMBIGUOUS_UNITS})`;

/** 単位から通貨を決める。単位が無いとき・決めきれないときは、すべての通貨を候補にする。 */
function currenciesOf(unit: string | undefined): readonly Currency[] {
  const found = unit === undefined ? undefined : CURRENCY_PATTERNS.find(([, pattern]) => pattern.test(unit));
  return found ? [found[0]] : CURRENCIES;
}

/**
 * 金額の数字。「1万2千」のほか、「1만 2천」のように位の後ろに空白が入る書き方も 1 つの金額として読む。
 * 空白でつなぐのは、直前が位の字（万・千・百）で、続く数がその位より小さいときだけにし、「2 個 500円」「1万 2万円」の
 * ような別々の数字をつなげない。長い数字の並びで読み取りに時間がかからないよう、1 つの数字の長さを限る。
 */
const AFTER_HUNDRED = '(?:\\s{0,2}\\d{1,2}(?![\\d.百千万萬백천만]))?';
const HUNDREDS = `\\d?[百백]${AFTER_HUNDRED}`;
const AFTER_THOUSAND = `(?:\\s{0,2}(?:${HUNDREDS}|\\d{1,3}(?![\\d.百千万萬백천만])))?`;
const THOUSANDS = `\\d?[千천]${AFTER_THOUSAND}`;
const AMOUNT =
  '\\d[\\d.百千万萬백천만]{0,20}' +
  `(?:(?<=[万萬만])\\s{1,2}(?:${THOUSANDS}|${HUNDREDS}|\\d{1,4}(?![\\d.百千万萬백천만]))|` +
  `(?<=[千천])\\s{1,2}(?:${HUNDREDS}|\\d{1,3}(?![\\d.百千万萬백천만]))|` +
  '(?<=[百백])\\s{1,2}\\d{1,2}(?![\\d.百千万萬백천만]))?';
/** 金額の始まり。数字や位の途中から読み始めない。 */
const AMOUNT_START = '(?<![\\d.百千万萬백천만])';
const RANGE = '(?:-|~|から|至|到|부터|에서|to\\b)';

const FREE_ANSWER = new RegExp(
  [
    '無料|無償|免费|免費|무료|공짜',
    // 英語の free は「feel free to」「barrier-free」など料金でない言い方が多いので、料金と分かる形だけを拾う
    '\\bfree of charge\\b|\\bfor free\\b|\\bcomplimentary\\b|\\bno (?:admission |entrance |entry )?(?:fee|charge)\\b',
    '\\bfree (?:admission|entry|entrance|parking|rental|shuttle|wi-?fi)\\b',
    '\\b(?:is|are) (?:also |completely |currently |always )?free\\b(?! (?:to|from|of)\\b)',
  ].join('|'),
  'gi'
);
/**
 * データの側は、言い方の違いで「無い」としないよう広めに読む。free の語だけのものと、「料金はかかりません」「入園料不要」の
 * ように無料と書かない言い方も、無料の記載とみなす。
 */
const FREE_SOURCE =
  /無料|無償|免费|免費|무료|공짜|\bfree\b|\bcomplimentary\b|\bno (?:charge|fee)\b|(?:料|料金|費用|お代|お金)[はも]?[^。\n\d]{0,8}?(?:かかりません|かからない|不要|[い要]りません|いただ(?:きません|いて(?:おり|い)ません))|不收费|不收費|(?:无需|無需|不用)付[费費]|(?:요금|비용)[^.\n\d]{0,6}?없/gi;
/**
 * データの側だけ: 終わりが 13 時以降の範囲（9:00〜17:00）は 24 時間の書き方なので、始まりを午前・午後のどちらにも取れる
 * 時刻としない（9:00 を 21 時の根拠にしない）。
 */
const RANGE_START_24H =
  /(?<![\d.:]|午前\s*|午後\s*|夜\s*)(\d{1,2})(?::(\d{2})|\s*時(?:\s*(?:(半)|(\d{1,2})\s*分))?)?\s*(?:-|~|から|至)\s*(?=(?:1[3-9]|2[0-4])\s*(?::\d{2}|時))/g;
const DISTANCE =
  /(?<![\d.])(\d+(?:\.\d+)?)\s*(km\b|kilomet(?:er|re)s?\b|キロメートル|キロ(?!グラム)|公里|킬로미터|킬로(?!그램)|m\b|met(?:er|re)s?\b|メートル|米|미터)/gi;
/** 単位の無い 1 未満の細かい小数（AI に渡した distance の数値を写したもの）。 */
const RAW_DISTANCE = /(?<![\d.])0\.\d{3,}/g;

/** 金額の文字列（「1万2千」「1만 2천」「1.5万」「300」）を数にする。 */
function parseAmount(text: string): number {
  const small = (part: string): number => {
    let sum = 0;
    for (const [, digits, unit] of part.matchAll(/(\d+(?:\.\d+)?)?([千천百백])?/g)) {
      if (digits === undefined && unit === undefined) continue;
      sum += Number(digits ?? 1) * (unit === undefined ? 1 : /[千천]/.test(unit) ? 1000 : 100);
    }
    return sum;
  };
  const parts = text.split(/[万萬만]/);
  return parts.length === 1 ? small(text) : (small(parts[0]) || 1) * 10_000 + small(parts.slice(1).join(''));
}

/** 時・分・午前午後から、0 時からの分の候補を作る。午前・午後が分からない 1〜12 時は両方。時刻でなければ null。 */
function timeKeys(hour: number, minute: number, meridiem: string | undefined): string[] | null {
  if (hour > 29 || minute > 59) return null;
  const at = (h: number) => String((h % 24) * 60 + minute);
  if (meridiem && !(NIGHT.test(meridiem) && hour === 12) && hour <= 12) {
    return [at(AM.test(meridiem) ? hour % 12 : (hour % 12) + 12)];
  }
  return hour >= 1 && hour <= 12 ? [at(hour), at(hour + 12)] : [at(hour)];
}

export interface ExtractFactsOptions {
  /** 文の言語。中国語の「点」は、日本語では個数（5点）なので、中国語のときだけ時刻とみなす。 */
  language?: QuestionLanguage | null;
  /** データの側を読むとき true。単位の無い書き方（「10-17」「大人 1000」）も値とみなし、取りこぼしを減らす。 */
  asSource?: boolean;
}

/** 文の中の時刻・金額・無料・距離を取り出す。 */
export function extractFacts(text: string, options: ExtractFactsOptions = {}): Fact[] {
  const { language = null, asSource = false } = options;
  const facts: Fact[] = [];
  let rest = normalizeForFacts(text);
  // 読み取った所は空白にして、同じ文字を別の形で二重に数えないようにする
  const eat = (re: RegExp, read: (...groups: Array<string | undefined>) => Fact | null) => {
    rest = rest.replace(re, (match: string, ...args: unknown[]) => {
      const fact = read(...(args as Array<string | undefined>));
      if (!fact) return match;
      facts.push(fact);
      return ' '.repeat(match.length);
    });
  };
  const time = (hour?: string, minute?: string, meridiem?: string): Fact | null => {
    const keys = timeKeys(Number(hour), Number(minute ?? 0), meridiem);
    return keys && { kind: 'time', keys };
  };
  // 数値が同じでも通貨が違えば別の値なので、通貨と数値を組にして照らす
  const price = (amount?: string, unit?: string): Fact => {
    const value = parseAmount(amount ?? '');
    return value === 0
      ? { kind: 'free', keys: ['free'] }
      : { kind: 'price', keys: currenciesOf(unit).map((c) => `${c}:${value}`) };
  };

  // ---- 時刻 ----
  const hourUnit = `(?:${[JA_HOUR, KO_HOUR, ...(asSource || language?.startsWith('zh') ? [ZH_HOUR] : [])].join('|')})`;
  const enClock = '\\d{1,2}(?:[:.]\\d{2})?\\s*[ap]\\.?\\s?m\\b';
  eat(/(?<!\d)24\s*(?:時間|hours?\b|小时|小時|시간)|\b24\/7\b/gi, () => ({ kind: 'time', keys: ['allday'] }));
  if (asSource) {
    eat(RANGE_START_24H, (h, m, half, min) => {
      const hour = Number(h);
      const minute = half ? 30 : Number(m ?? min ?? 0);
      return hour <= 12 && minute <= 59 ? { kind: 'time', keys: [String(hour * 60 + minute)] } : null;
    });
  }
  // 範囲の始まり（「9〜17時」「9 to 5 pm」の 9）は、単位が後ろの値にだけ付くので先に読む
  eat(new RegExp(`(?<![\\d.:])(\\d{1,2})(?::(\\d{2}))?\\s*${RANGE}\\s*(?=${enClock})`, 'gi'), (h, m) => time(h, m));
  eat(new RegExp(`${MERIDIEM}(?<![\\d.:])(\\d{1,2})\\s*${RANGE}\\s*(?=${MERIDIEM}\\d{1,2}\\s*${hourUnit})`, 'g'), (mer, h) =>
    time(h, undefined, mer)
  );
  eat(/(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s?m\b/gi, (h, m, mer) => time(h, m, mer));
  eat(new RegExp(`${MERIDIEM}(?<![\\d.:])(\\d{1,2}):(\\d{2})(?!\\d)`, 'g'), (mer, h, m) => time(h, m, mer));
  eat(
    new RegExp(`${MERIDIEM}(?<![\\d.:])(\\d{1,2})\\s*${hourUnit}(?:\\s*(?:(半|반)|(\\d{1,2})\\s*[分분]))?`, 'g'),
    (mer, h, half, m) => time(h, half ? '30' : m, mer)
  );
  eat(/正午|정오|\bnoon\b/gi, () => time('12', '0', '午後'));
  eat(/자정|零時|零点|\bmidnight\b/gi, () => time('0'));

  // ---- 金額・無料 ----
  // 範囲の始まり（「300〜700円」の 300）には、後ろの値の単位の通貨を当てる
  eat(new RegExp(`${AMOUNT_START}(${AMOUNT})\\s*${RANGE}\\s*(?=[¥$€₩]?${AMOUNT}\\s*-?\\s*${CURRENCY})`, 'gi'), (amount, unit) =>
    price(amount, unit)
  );
  eat(new RegExp(`([¥$€₩]|\\b(?:jpy|usd|krw|eur)(?=\\s))\\s*(${AMOUNT})`, 'gi'), (unit, amount) => price(amount, unit));
  eat(new RegExp(`${AMOUNT_START}(${AMOUNT})\\s*-?\\s*${CURRENCY}`, 'gi'), (amount, unit) => price(amount, unit));
  eat(asSource ? FREE_SOURCE : FREE_ANSWER, () => ({ kind: 'free', keys: ['free'] }));

  // ---- 距離 ----
  eat(DISTANCE, (value, unit) => ({
    kind: 'distance',
    keys: [String(Math.round(Number(value) * (/^(?:k|キロ|公里|킬로)/i.test(unit ?? '') ? 1000 : 1)))],
  }));
  eat(RAW_DISTANCE, () => ({ kind: 'distance', keys: ['raw'] }));

  // ---- データの側だけ: 単位の無い書き方 ----
  if (asSource) {
    for (const [, from, to] of rest.matchAll(/(?<![\d.:-])(\d{1,2})\s*[-~]\s*(\d{1,2})(?![\d.:-]|\s*\p{L})/gu)) {
      for (const hour of [from, to]) {
        const fact = time(hour);
        if (fact) facts.push(fact);
      }
    }
    for (const [, amount] of rest.matchAll(/(?<![\d.:-])(\d{2,})(?![\d.:%-]|\p{L})/gu)) facts.push(price(amount));
  }
  return facts;
}

/** 保存先の記録に説明などの項目が無いと、型と違って undefined が来るので、文字列だけを残す（後検査のために 500 にしない）。 */
function onlyStrings(texts: ReadonlyArray<string | undefined>): string[] {
  return texts.filter((t): t is string => typeof t === 'string');
}

/** AI に渡したデータの文から、データにある値の集まりを作る。 */
export function buildFactSource(texts: ReadonlyArray<string | undefined>): FactSource {
  const source: Record<FactKind, Set<string>> = {
    time: new Set(),
    price: new Set(),
    free: new Set(),
    distance: new Set(),
  };
  for (const text of onlyStrings(texts)) {
    for (const fact of extractFacts(text, { asSource: true })) {
      for (const key of fact.keys) source[fact.kind].add(key);
    }
  }
  return source;
}

export function isGrounded(fact: Fact, source: FactSource): boolean {
  return fact.keys.some((key) => source[fact.kind].has(key));
}

// ---- 登録名を伏せる ----

/** 登録名の代わりに置く文字の始まり（私用領域。1 文字で 1 つの名前を表す）。 */
const NAME_MASK_START = 0xe000;
const PRIVATE_USE = /[\uE000-\uF8FF]/g;

/**
 * 登録名（「24時間ATM」「No.1ホール」など）の中の数字や句点を、値や文の終わりと取り違えないよう、1 文字の印に置き換える。
 * restore で元の名前に戻す。数字と記号だけの名前は、文の中の時刻や金額まで伏せてしまうので対象にしない。
 */
function maskNames(text: string, names: ReadonlyArray<string | undefined>): { masked: string; restore: (part: string) => string } {
  let masked = text.replace(PRIVATE_USE, '');
  const used: string[] = [];
  const targets = [...new Set(onlyStrings(names))].filter((n) => n.length >= 2 && /\p{L}/u.test(n)).sort((a, b) => b.length - a.length);
  for (const name of targets) {
    if (!masked.includes(name)) continue;
    masked = masked.split(name).join(String.fromCharCode(NAME_MASK_START + used.length));
    used.push(name);
  }
  return {
    masked,
    restore: (part) => part.replace(PRIVATE_USE, (ch) => used[ch.charCodeAt(0) - NAME_MASK_START] ?? ''),
  };
}

export interface CountFactsOptions {
  language?: QuestionLanguage | null;
  /** 伏せる登録名（スポット名・エリア名など）。 */
  names?: readonly string[];
}

/** 文の中の、データに無い値の数を種類ごとに数える（評価の採点用）。 */
export function countUngroundedFacts(
  text: string,
  source: FactSource,
  options: CountFactsOptions = {}
): Record<FactKind, number> {
  const counts: Record<FactKind, number> = { time: 0, price: 0, free: 0, distance: 0 };
  const { masked } = maskNames(text, options.names ?? []);
  for (const fact of extractFacts(masked, { language: options.language })) {
    if (!isGrounded(fact, source)) counts[fact.kind]++;
  }
  return counts;
}

// ---- 文の差し替え ----

/** 外した文の代わりに足す、外国語の決まった文。日本語は NOTICE_JA と、エリアに登録した該当なしの案内文。 */
const NOTICE_JA = '時間・料金については、確かな情報がありません。';
export const FOREIGN_NOTICES = {
  en: "We don't have confirmed information about hours or fees. Please check with a staff member.",
  ko: '시간과 요금에 대한 확실한 정보가 없습니다. 직원에게 확인해 주세요.',
  'zh-Hans': '关于时间和费用，目前没有确切的信息。请向工作人员确认。',
  'zh-Hant': '關於時間和費用，目前沒有確切的資訊。請向工作人員確認。',
} as const;
type NoticeLanguage = 'ja' | keyof typeof FOREIGN_NOTICES;

/** 足す文の言語。質問の言語が決められないときは、登録名を伏せた答えの文字の種類で決める。 */
function noticeLanguage(language: QuestionLanguage | null, maskedAnswer: string): NoticeLanguage {
  if (language === 'zh') return 'zh-Hans';
  if (language !== null) return language;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(maskedAnswer)) return 'ja';
  if (/\p{Script=Hangul}/u.test(maskedAnswer)) return 'ko';
  return /\p{Script=Han}/u.test(maskedAnswer) ? 'zh-Hans' : 'en';
}

/**
 * 文の区切り。半角のピリオドは、小数・a.m. to・No. 5 などで切らないよう、後ろが空白と小文字・数字以外の字か、
 * 文の終わりのときだけ区切りとみなす。a.m. / p.m. の後の曜日・月の名前も、同じ文の続きとみなす。
 * 区切りの後の閉じ引用符・閉じかっこ（"... $5." や (... 5 p.m.)）は、前の文に含める。
 */
const CLOSING = '["\'”’」』）)\\]]{0,4}';
const DATE_NAMES = 'Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
const SENTENCE_END = new RegExp(
  [
    `[。！？!?]+${CLOSING}`,
    '\\n+',
    `(?<![ap]\\.m)\\.(?=${CLOSING}(?:\\s+[^a-z0-9\\s]|\\s*$))${CLOSING}`,
    `(?<=[ap]\\.m)\\.(?=${CLOSING}(?:\\s+(?!${DATE_NAMES})[^a-z0-9\\s]|\\s*$))${CLOSING}`,
  ].join('|'),
  'g'
);

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    out.push(text.slice(start, end));
    start = end;
  }
  out.push(text.slice(start));
  return out.filter((s) => s.trim().length > 0);
}

export interface AnswerFactCheckInput {
  /** 来館者に見せる答え（目印や内部の番号を置き換えた後の文）。 */
  text: string;
  /** 2 段目の AI に渡したデータの文。distance の数値と指示文の例は入れない。 */
  sourceTexts: ReadonlyArray<string | undefined>;
  question: string;
  language: QuestionLanguage | null;
  names: ReadonlyArray<string | undefined>;
  /** エリアに登録した該当なしの案内文（日本語の答えに足す。無ければ既定の文）。 */
  fallbackMessage: string | undefined;
  mode: FactCheckMode;
}

export interface AnswerFactCheckResult {
  text: string;
  /** 文を外して差し替えたか。 */
  replaced: boolean;
  /** データにも質問にも無い値の数（種類ごと）。 */
  counts: Record<(typeof REPLACED_FACT_KINDS)[number], number>;
  /** 質問にだけある値の数。来館者の書いた時刻に触れただけのことがあるので、差し替えずに数える。 */
  questionOnly: number;
}

/**
 * 答えの中の時刻・金額・無料が、渡したデータにあるかを文ごとに確かめる。mode が 'replace' なら、データに無い値を含む文だけを
 * 外し、確かな情報が無いことを伝える決まった文を最後に 1 回足す。'record' なら数えるだけで、答えは変えない。
 */
export function checkAnswerFacts(input: AnswerFactCheckInput): AnswerFactCheckResult {
  const source = buildFactSource(input.sourceTexts);
  const asked = buildFactSource([input.question]);
  const { masked, restore } = maskNames(input.text, input.names);
  const language = noticeLanguage(input.language, masked);
  const counts: AnswerFactCheckResult['counts'] = { time: 0, price: 0, free: 0 };
  let questionOnly = 0;

  const kept = splitSentences(masked).filter((sentence) => {
    let keep = true;
    for (const fact of extractFacts(sentence, { language })) {
      if (fact.kind === 'distance' || isGrounded(fact, source)) continue;
      if (isGrounded(fact, asked)) {
        questionOnly++;
        continue;
      }
      counts[fact.kind]++;
      keep = false;
    }
    return keep;
  });

  const found = counts.time + counts.price + counts.free > 0;
  if (!found || input.mode === 'record') return { text: input.text, replaced: false, counts, questionOnly };

  const rest = restore(kept.join('')).trim();
  // 日本語と中国語は文の間に空白を入れない
  const separator = rest === '' || language === 'ja' || language.startsWith('zh') ? '' : ' ';
  return { text: `${rest}${separator}${buildNotice(language, rest, input.fallbackMessage)}`, replaced: true, counts, questionOnly };
}

/** 外した文の代わりの文。日本語で、残した文に登録の案内文がもうあるときは、同じ文を 2 回出さない。 */
function buildNotice(language: NoticeLanguage, rest: string, fallbackMessage: string | undefined): string {
  if (language !== 'ja') return FOREIGN_NOTICES[language];
  const message = fallbackMessage?.trim() || DEFAULT_FALLBACK_MESSAGE;
  return isFallbackAnswer(rest, message) ? NOTICE_JA : `${NOTICE_JA}${message}`;
}
