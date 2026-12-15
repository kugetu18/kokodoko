/**
 * ハイブリッド検索の文字列処理（純関数）。索引を作るときと質問を分割するときに同じ処理を使う。
 *
 *   - normalize: NFKC → 小文字化 → 連続する空白を 1 つにして前後を落とす（全角英数字と半角カナがそろう）。
 *   - tokenize: normalize の後、Intl.Segmenter('ja', { granularity: 'word' }) の isWordLike だけを使い、
 *     機能語（1 文字のひらがなと STOP_WORDS）を外す。1 文字の漢字（場・階）は残す。
 *   - contentHash: sha256 の hex（埋め込みの再利用の判定に使う。呼び出し側が normalize 済みの文字列を渡す）。
 *
 * 分割の結果は ICU の版で変わりうる（Node 22 の full-icu が前提。ICU 77.1 で確認）。
 */
import { createHash } from 'node:crypto';

/**
 * 機能語の固定リスト（normalize 後の形）。助詞・助動詞・疑問詞の定型だけに限る。
 *
 * リストは「Segmenter が実際に出す形」で書く。定型の多くは 1 語として出ない（でした → で|した、
 * ました → ま|した、でしょうか → で|しょう|か、ですか → です|か、ありません → ありま|せん、
 * ください → くだ|さい）ので、「でした」「ください」のような形を入れても一致しない。1 文字の断片（で・ま・か）は
 * SINGLE_HIRAGANA で別に外す。
 *
 * 動詞・形容詞の断片（でし・まし・あり・こと・どう・てい・でき・した など）は入れない。それ単体では
 * 機能語でなく、ひらがなの固有名詞（「ことり館」→ こと|り|館、「あり地獄」→ あり|地獄）の語を消してしまうため。
 * 例外として、Segmenter が定型を割ったときにしか出ない断片（「ありますか」→ ありま|すか、「ません」→ ま|せん、
 * 「でしょうか」→ で|しょう|か、「ください」→ くだ|さい）は「定型の断片」として入れる。「さいたま市」は
 * さいたま|市 で「さい」単独にはならない。「でした」→ で|した の「した」と、「できますか」→ でき|ます|か の
 * 「でき」は動詞（する・できる）と区別できないので、今は入れていない（eval で決める）。
 * 「ある」「いる」「する」は補助動詞（〜てある・〜ている）として質問のほぼすべてに出るので残している。
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
  // 助詞（2 文字以上）
  'から',
  'まで',
  'より',
  'ので',
  'など',
  'でも',
  // 助動詞（1 語で出るもの: いいですか → いい|です|か、入れますか → 入れ|ます|か）
  'です',
  'ます',
  // 定型を Segmenter が割ったときの断片
  'ありま', // ありますか → ありま|すか、ありません → ありま|せん
  'すか',
  'せん', // ません → ま|せん
  'しょう', // でしょうか → で|しょう|か、ましょう → ま|しょう
  'くだ', // ください → くだ|さい（教えてください → 教え|て|くだ|さい）
  'さい',
  // 補助動詞
  'ある',
  'いる',
  'する',
  // 疑問詞（「なに」は な|に に割れるので SINGLE_HIRAGANA で外れる）
  'いくら',
  'どこ',
  'いつ',
  'なん',
  '何',
  'どれ',
  'どの',
  'どちら',
  'だれ',
  '誰',
]);

/** 1 文字のひらがな（助詞など）。 */
const SINGLE_HIRAGANA = /^[ぁ-ゟ]$/;

interface WordSegment {
  segment: string;
  isWordLike?: boolean;
}

interface WordSegmenter {
  segment(input: string): Iterable<WordSegment>;
}

type SegmenterConstructor = new (locale: string, options: { granularity: 'word' }) => WordSegmenter;

// tsconfig の lib が ES2020 で Intl.Segmenter（ES2022）の型が無いため、必要な形だけを自前で書く。
let segmenter: WordSegmenter | null = null;

function getSegmenter(): WordSegmenter {
  if (segmenter) return segmenter;
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterConstructor }).Segmenter;
  if (typeof Ctor !== 'function') {
    throw new Error('Intl.Segmenter が使えません（full-icu の Node 22 以降が必要です）');
  }
  segmenter = new Ctor('ja', { granularity: 'word' });
  return segmenter;
}

export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function isStopWord(token: string): boolean {
  return SINGLE_HIRAGANA.test(token) || STOP_WORDS.has(token);
}

export function tokenize(text: string): string[] {
  const normalized = normalize(text);
  if (normalized === '') return [];
  const tokens: string[] = [];
  for (const s of getSegmenter().segment(normalized)) {
    if (!s.isWordLike) continue;
    if (isStopWord(s.segment)) continue;
    tokens.push(s.segment);
  }
  return tokens;
}

export function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
