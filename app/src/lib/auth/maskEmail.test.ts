import { describe, expect, it } from 'vitest';
import { maskEmail } from './maskEmail';

describe('maskEmail', () => {
  it.each([
    ['通常', 'kanri@example.com', 'k***@e***.com'],
    ['ローカル部が 1 文字', 'a@example.com', 'a***@e***.com'],
    ['ドメインが 1 文字（ドットなし）', 'user@x', 'u***@x***'],
    ['ドットが複数のドメイン', 'user@mail.sub.example.co.jp', 'u***@m***.jp'],
    ['ドメインにドットが無い', 'user@localhost', 'u***@l***'],
    ['ドメインがドットで終わる', 'user@example.', 'u***@e***.'],
    ['@ が複数（最後の @ で分ける）', 'a@b@example.com', 'a***@e***.com'],
    ['先頭がサロゲートペア', '😀user@example.com', '😀***@e***.com'],
  ])('%s: %s → %s', (_label, value, expected) => {
    expect(maskEmail(value)).toBe(expected);
  });

  it.each([
    ['@ が無い', 'user.example.com'],
    ['空', ''],
    ['ローカル部が空', '@example.com'],
    ['ドメインが空', 'user@'],
    ['@ だけ', '@'],
  ])('%s なら *** だけ: %s', (_label, value) => {
    expect(maskEmail(value)).toBe('***');
  });

  it('元のアドレスのローカル部・ドメイン名を含まない', () => {
    const masked = maskEmail('secretname@hiddendomain.example.com');
    expect(masked).toBe('s***@h***.com');
    expect(masked).not.toContain('secretname');
    expect(masked).not.toContain('hiddendomain');
  });
});
