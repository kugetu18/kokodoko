/**
 * ログに出すためにメールアドレスを伏せる（誰がログインしたかの見当がつく程度だけを残す）。
 *
 *   - ローカル部: 先頭 1 文字 + `***`
 *   - ドメイン:   先頭 1 文字 + `***` + 最後のドットから後ろ（ドットが無ければ先頭 1 文字 + `***` だけ）
 *   - `@` が無い・ローカル部かドメインが空: `***`
 *
 * 例: `user@example.com` → `u***@e***.com`
 */
const MASK = '***';

/** 先頭の 1 文字（サロゲートペアを分割しないよう、コードポイント単位で取る） */
function firstCharacter(value: string): string {
  return String.fromCodePoint(value.codePointAt(0) as number);
}

export function maskEmail(value: string): string {
  const at = value.lastIndexOf('@');
  if (at === -1) return MASK;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local === '' || domain === '') return MASK;

  const lastDot = domain.lastIndexOf('.');
  const suffix = lastDot === -1 ? '' : domain.slice(lastDot);
  return `${firstCharacter(local)}${MASK}@${firstCharacter(domain)}${MASK}${suffix}`;
}
