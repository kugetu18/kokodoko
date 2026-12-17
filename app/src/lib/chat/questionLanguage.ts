// 来館者の質問の言語を、文字種と決まった言い回しだけで判定する純関数（ライブラリは使わない）。
// Stage2 の材料（スポット・ナレッジ・指示文）はほぼ日本語なので、AI が質問の言語を取り違えやすい。
// 判定できたときだけ言語名を Stage2 に伝え、決められないもの（略語だけ・漢字だけの短い語・記号だけ・
// 骨組みの言語が分からない混ざった文）は null にして、指示文の「質問の文と同じ言語」の扱いに任せる。
// 漢字だけの短い日本語（「授乳室」「駐車場」など）を中国語と取り違えないことを優先する。

export type QuestionLanguage = 'ja' | 'en' | 'ko' | 'zh-Hans' | 'zh-Hant' | 'zh';

/** Stage2 に伝える言語名。 */
export const QUESTION_LANGUAGE_NAMES_JA: Record<QuestionLanguage, string> = {
  ja: '日本語',
  en: '英語',
  ko: '韓国語',
  'zh-Hans': '中国語（簡体字）',
  'zh-Hant': '中国語（繁体字）',
  zh: '中国語',
};

const HIRAGANA = /\p{Script=Hiragana}/gu;
const KATAKANA = /\p{Script=Katakana}/gu;
const HAN = /\p{Script=Han}/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LATIN_WORD = /\p{Script=Latin}[\p{Script=Latin}'’]*/gu;

/**
 * 英語と言い切る手がかりの語（疑問詞・be 動詞・助動詞・冠詞・代名詞など）。
 * ほかのラテン文字の言語と綴りが重なる語（a・i・in・to・me・was・will・an など）は入れない。
 */
const ENGLISH_STRONG_WORDS = new Set([
  'where', 'what', 'when', 'which', 'who', 'how', 'why',
  'is', 'are', 'were', 'do', 'does', 'did', 'can', 'could', 'would', 'should',
  'the', 'there', 'any', 'you', 'your', 'my', 'we', 'our', 'this', 'that',
  'for', 'with', 'from', 'and', 'near', 'nearest', 'please', 'much', 'many', "i'm",
]);
/** 英語でよく使うが、ほかの言語にも同じ綴りがある短い語（強い手がかりと組み合わさったときだけ数える）。 */
const ENGLISH_WEAK_WORDS = new Set(['a', 'i', 'to', 'it', 'in', 'me', 'at', 'on', 'of']);
/**
 * 英字以外の文字（仮名・ハングル・漢字）が混ざる文で、英語の骨組みとみなす書き出しの語（疑問詞・助動詞など）。
 * 「Beauty and the Beast はどこ？」のように、英語の名前の中の機能語で英語と決めないため。
 */
const ENGLISH_OPENERS = [
  'where', 'what', 'when', 'which', 'who', 'how', 'why',
  'is', 'are', 'do', 'does', 'did', 'can', 'could', 'would', 'should', 'please', "i['’]m",
];
/** 文の最初の語（先頭の記号・空白は飛ばす）が ENGLISH_OPENERS のどれかか。 */
const ENGLISH_OPENER = new RegExp(`^[^\\p{L}]*(?:${ENGLISH_OPENERS.join('|')})(?![\\p{L}'’])`, 'iu');
/** 英字以外の文字が無い入力で、英語と決めない英字の語数の上限（名前だけの入力を英語と取り違えないため）。 */
const MAX_LATIN_WORDS_UNDECIDED = 2;
/** 強い手がかりが 1 語だけのとき、英語とみなすのに要る「手がかりの語 ÷ 英字の語」の割合。 */
const ENGLISH_MIN_RATIO_WITH_ONE_STRONG = 0.4;

/**
 * 日本語では使わない、中国語の言い回しや字（簡体字・繁体字の両方）。
 * 日本語でも使う字（几・這・可 など）は 1 字では入れず、中国語だけの言い回し（几点・這裡 など）で入れる。
 */
const CHINESE_MARKERS = [
  '哪', '吗', '嗎', '呢', '么', '麼', '吧', '们', '們', '这', '這裡',
  '请问', '請問', '几点', '幾點', '多少钱', '多少錢', '有没有', '有沒有',
];
/** 日本語の漢字（常用漢字・人名用漢字や、よく使う表外字）には無い簡体字。 */
const SIMPLIFIED_ONLY = new Set([...'们这么吗门车间钱务饮问请为发说时对样还进动边厕馆闭园儿买卖东场电厅处线显统让给过见习师关开话语认应该婴轮储币药护乐欢从']);
/** 字体で綴りが分かれる言い回し（「里」「裡」のように、1 字では日本語と区別できない字を含むもの）。 */
const SIMPLIFIED_PHRASES = ['哪里', '这里', '那里'];
const TRADITIONAL_PHRASES = ['哪裡', '這裡', '那裡'];
/** 日本語の漢字には無い繁体字（日本語と同じ形の字は入れない）。 */
const TRADITIONAL_ONLY = new Set([...'們這麼嗎錢沒發說對樣廁兒賣廳處點號區顯讓關應藥樂歡從']);

/**
 * 日本語の文の骨組みの手がかり: 平仮名以外の字に空白を挟まずに続く助詞（「Can★Doはどこ？」の「は」）と、
 * 文の終わりの語尾・疑問詞（「〜ますか」「どこ？」）。
 * 平仮名の名前（「Where is はなの広場?」の「は」「の」）は、前が空白か平仮名なので助詞として数えない。
 */
const JAPANESE_GRAMMAR =
  /(?<=[\p{L}\p{N}])(?<!\p{Script=Hiragana})[はがをにでへもと]|(?:どこ|です|ます|ください|たい)か?[\s?？!！。.]*$/u;
/** 韓国語の文の骨組みの手がかり: 疑問詞・語尾と、語の終わりの助詞。 */
const KOREAN_GRAMMAR = /어디|[나아어예에]요|습니까|주세요|[은는을를](?!\p{Script=Hangul})/u;

function count(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/**
 * 英語の骨組みの文か（英語の手がかりの語の数と割合で決める）。
 * 英字以外の文字が混ざる文は、英語の疑問詞・助動詞で書き出しているときだけ英語とみなす
 * （ほかの言語の文法の手がかりがある文は、呼び出し側で英語にしない）。
 */
function looksEnglish(text: string, hasOtherScript: boolean): boolean {
  if (hasOtherScript && !ENGLISH_OPENER.test(text)) return false;
  const words = (text.toLowerCase().match(LATIN_WORD) ?? []).map((w) => w.replace(/’/g, "'"));
  if (words.length === 0) return false;
  const strong = new Set(words.filter((w) => ENGLISH_STRONG_WORDS.has(w))).size;
  if (strong >= 2) return true;
  if (strong === 0) return false;
  const hits = words.filter((w) => ENGLISH_STRONG_WORDS.has(w) || ENGLISH_WEAK_WORDS.has(w)).length;
  return hits >= 2 && hits / words.length >= ENGLISH_MIN_RATIO_WITH_ONE_STRONG;
}

/** 中国語と決めたときの字体（簡体字だけ・繁体字だけの字があればそれ、どちらとも言えなければ 'zh'）。 */
function chineseVariant(text: string): QuestionLanguage {
  const chars = [...text];
  const simplified = chars.some((c) => SIMPLIFIED_ONLY.has(c)) || SIMPLIFIED_PHRASES.some((p) => text.includes(p));
  const traditional = chars.some((c) => TRADITIONAL_ONLY.has(c)) || TRADITIONAL_PHRASES.some((p) => text.includes(p));
  if (simplified && !traditional) return 'zh-Hans';
  if (traditional && !simplified) return 'zh-Hant';
  return 'zh';
}

/**
 * 質問の言語を判定する。決められなければ null。
 * 順番: 英語の骨組み → ハングル → 中国語 → 日本語。固有の名前（別の言語の文字）に引きずられないよう、
 * 文の骨組みになる語（英語の機能語・ハングルの量・中国語だけの言い回し・平仮名）で決める。
 */
export function detectQuestionLanguage(raw: string): QuestionLanguage | null {
  const text = raw.normalize('NFKC');
  const hiragana = count(text, HIRAGANA);
  const katakana = count(text, KATAKANA);
  const han = count(text, HAN);
  const hangul = count(text, HANGUL);

  const koreanCue = KOREAN_GRAMMAR.test(text);
  const chineseMarker = CHINESE_MARKERS.some((m) => text.includes(m));

  // 英語の機能語が骨組みになっていれば英語（「Where is ひだまり草原?」のように名前が別の文字でもよい）。
  // ほかの文字が混ざり、その言語の助詞・語尾・言い回しがある文（「Can★Doはどこ？」）は英語にしない。
  const hasOtherScript = hiragana + katakana + han + hangul > 0;
  const otherGrammar = JAPANESE_GRAMMAR.test(text) || koreanCue || chineseMarker;
  // 英字だけで 1〜2 語の入力（「Can★Do」「Can Do」のような店の名前だけのもの）は、英語と決めない
  const latinWords = text.match(LATIN_WORD)?.length ?? 0;
  const tooShortForEnglish = !hasOtherScript && latinWords <= MAX_LATIN_WORDS_UNDECIDED;
  if (!tooShortForEnglish && looksEnglish(text, hasOtherScript) && !(hasOtherScript && otherGrammar)) return 'en';

  // ハングルが平仮名より多ければ韓国語。平仮名も混ざる文は、韓国語の文法の手がかりがあるときだけ
  // （「ここドコ動物園은 몇 시에 닫아요?」は韓国語、「화장실は？」「서울どこ」は決めない）。
  if (hangul >= 2 && hangul > hiragana && (hiragana === 0 || koreanCue)) return 'ko';
  if (hangul > 0) return null;

  // 中国語だけの言い回しや簡体字があれば中国語。平仮名があれば骨組みが分からないので決めない。
  // 片仮名は、スポット名（「西ゲート授乳室在哪里？」など）として混ざりうるので妨げにしない。
  // 繁体字は字体を決めるのにだけ使う（「慶應」「藥局」のように日本語の固有の名前にも旧字体が残るため）。
  const chineseSignal =
    chineseMarker ||
    SIMPLIFIED_PHRASES.some((p) => text.includes(p)) ||
    [...text].some((c) => SIMPLIFIED_ONLY.has(c));
  if (chineseSignal && han >= 2) return hiragana > 0 ? null : chineseVariant(text);

  // 平仮名（助詞など）があれば日本語。片仮名だけの語（「トイレ」）も日本語とみなす。
  if (hiragana > 0) return 'ja';
  if (katakana > 0 && han === 0) return 'ja';

  // 漢字だけの短い語・英字の略語だけ・記号だけ・片仮名と漢字だけの語は決めない
  return null;
}
