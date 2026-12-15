// 回答の言語判定。日本語の回答に英字のスポット名が入っても英語と判定しないよう、固有名を除いてから数える。
// 判定は文字種の数だけで行う（形態素解析はしない）。
export type DetectedLanguage = 'ja' | 'en' | 'zh' | 'ko' | 'mixed' | 'unknown';

export interface DetectLanguageOptions {
  /** 取り除く固有名（スポット名・読み・アンカー名・エリア名）。 */
  stripNames?: readonly string[];
}

const HIRAGANA = /\p{Script=Hiragana}/gu;
const KATAKANA = /\p{Script=Katakana}/gu;
const HAN = /\p{Script=Han}/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LATIN = /\p{Script=Latin}/gu;

function count(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** zh と判定するときの「ハングルとかながほぼ無い」の上限（文字の割合）。片仮名の固有名が少し残る中国語の回答を zh に数える。 */
const ZH_MAX_KANA_HANGUL_RATIO = 0.3;

/** 比較用の正規化: NFKC → 小文字化 → 曲がった引用符を直線の引用符に（’ ‘ → '、“ ” → "）。 */
export function normalizeForDetection(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}

export function detectLanguage(text: string, options: DetectLanguageOptions = {}): DetectedLanguage {
  // 固有名の除去は、本文と名前の両方を同じく正規化してから行う（大文字小文字・引用符の揺れを吸収する）
  let s = normalizeForDetection(text);
  const names = [...(options.stripNames ?? [])]
    .map(normalizeForDetection)
    .filter((n) => n.trim().length > 0)
    .sort((a, b) => b.length - a.length);
  for (const name of names) s = s.split(name).join(' ');

  const hira = count(s, HIRAGANA);
  const kata = count(s, KATAKANA);
  const han = count(s, HAN);
  const hangul = count(s, HANGUL);
  const latin = count(s, LATIN);
  const total = hira + kata + han + hangul + latin;
  if (total === 0) return 'unknown';

  const kana = hira + kata;
  // 日本語の文には平仮名（助詞など）がある。平仮名の無い「漢字 ＋ 片仮名」は中国語の回答に名前が残ったものとみなす
  if (hira >= 1 && kana >= 2 && (kana + han) / total >= 0.5) return 'ja';
  if (hangul / total >= 0.5) return 'ko';
  if (han / total >= 0.5 && (hangul + kana) / total < ZH_MAX_KANA_HANGUL_RATIO) return 'zh';
  // かなが 1 文字でもあれば en にしない（英字の名前が除ききれずに残った短い日本語の回答を英語と数えない）
  if (kana === 0 && latin / total >= 0.7) return 'en';
  return 'mixed';
}
