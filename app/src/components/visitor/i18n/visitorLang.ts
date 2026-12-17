/**
 * 来館者画面の最初の言語を、端末の言語の設定（Accept-Language ヘッダー）から決める。
 *
 *  - q の値で順位を付け、日本語（ja）と英語（en）のうち上のほうを選ぶ。同じ値なら、ヘッダーの前にあるほう。
 *    地域の違い（ja-JP、en-US など）は見ない。
 *  - 日本語も英語も受け入れない端末（中国語・韓国語など）は英語にする。q=0（受け入れない）と書かれた言語は、無いのと同じ。
 *  - ヘッダーが無い・空・読めない・「*」だけのときは日本語にする。言語の手がかりが無く、QR を読む人の多くは日本語のため
 *    （デプロイの後の確認の curl も、このヘッダーを送らない）。
 *
 * サーバーで決めて画面に初期値として渡す（ブラウザーで navigator.language を読むと、サーバーとブラウザーの描画がずれる）。
 */
import type { VisitorLocale } from './visitorText';

// 言語の札（en、ja-JP、zh-Hant-TW など）。英字 1〜8 文字の後に、英数字 1〜8 文字の部分が続く
const LANGUAGE_TAG = /^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/i;
// q の値（0〜1、小数は 3 桁まで）
const QUALITY = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

interface Preference {
  // 言語の札の先頭の部分（小文字）。「*」はそのまま
  language: string;
  quality: number;
}

// 1 つの項目（「ja-JP;q=0.8」など）を読む。読めなければ null
function parseItem(item: string): Preference | null {
  const [rawTag, ...params] = item.split(';').map((part) => part.trim());
  if (rawTag !== '*' && !LANGUAGE_TAG.test(rawTag)) return null;
  let quality = 1;
  for (const param of params) {
    const [name, value = ''] = param.split('=').map((part) => part.trim());
    if (name.toLowerCase() !== 'q') continue;
    if (!QUALITY.test(value)) return null;
    quality = Number(value);
  }
  return { language: rawTag.split('-')[0].toLowerCase(), quality };
}

/** Accept-Language ヘッダーの値から、来館者画面の最初の言語を選ぶ。 */
export function pickVisitorLocale(acceptLanguage: string | null | undefined): VisitorLocale {
  const preferences = (acceptLanguage ?? '')
    .split(',')
    .map(parseItem)
    .filter((p): p is Preference => p !== null && p.quality > 0);

  // q の大きい順。sort は安定なので、同じ値はヘッダーの順のまま
  const ranked = [...preferences].sort((a, b) => b.quality - a.quality);
  const best = ranked.find((p) => p.language === 'ja' || p.language === 'en');
  if (best) return best.language as VisitorLocale;

  // 日本語も英語も無い。「*」以外の言語があれば英語、言語の手がかりが無ければ日本語
  return preferences.some((p) => p.language !== '*') ? 'en' : 'ja';
}

/** 切り替えのボタンで選ぶ、もう一方の言語。 */
export function otherVisitorLocale(locale: VisitorLocale): VisitorLocale {
  return locale === 'ja' ? 'en' : 'ja';
}
