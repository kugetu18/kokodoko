import { MAX_MESSAGE_LENGTH } from '@/lib/chat/constants';

/**
 * 質問の文字数を、サーバーが受け付ける上限（MAX_MESSAGE_LENGTH）に収める。
 *
 * 入力欄の maxLength は、人が打つ・貼り付ける入力にだけ効き、プログラムから入れる値（音声入力の結果）には効かない。
 * そこで、プログラムから入れる値はこの関数で同じ上限に切る。
 * 数え方はサーバーと同じ UTF-16 の長さ。絵文字などの 2 つ組の文字の前半だけが残ると壊れた文字になるので、その場合は前半も落とす。
 */
export function clampQuestion(text: string): string {
  if (text.length <= MAX_MESSAGE_LENGTH) return text;
  const cut = text.slice(0, MAX_MESSAGE_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  // 2 つ組の前半（0xD800〜0xDBFF）で終わっているときは、後半が切れているので落とす
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
