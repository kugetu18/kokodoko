import { describe, expect, it } from 'vitest';
import { MAX_MESSAGE_LENGTH } from '@/lib/chat/constants';
import { clampQuestion } from './clampQuestion';

describe('clampQuestion（質問の文字数をサーバーの上限に収める）', () => {
  // 上限以下はそのまま返す（境界の上限ちょうども含む）
  it.each([[''], ['トイレはどこ？'], ['あ'.repeat(MAX_MESSAGE_LENGTH)]])('上限以下の文字列はそのまま返す（長さ %#）', (text) => {
    expect(clampQuestion(text)).toBe(text);
  });

  it('上限を超えた分を切り落とし、上限ちょうどの長さにする', () => {
    const clamped = clampQuestion('あ'.repeat(MAX_MESSAGE_LENGTH + 30));
    expect(clamped).toBe('あ'.repeat(MAX_MESSAGE_LENGTH));
  });

  // 絵文字は UTF-16 で 2 つ組。上限の境目で前半だけが残ると壊れた文字になるので、前半も落とす
  it('2 つ組の文字が上限の境目で割れるときは、前半も落とす', () => {
    const text = `${'あ'.repeat(MAX_MESSAGE_LENGTH - 1)}😀あ`;
    const clamped = clampQuestion(text);
    expect(clamped).toBe('あ'.repeat(MAX_MESSAGE_LENGTH - 1));
    expect(clamped.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
  });

  it('2 つ組の文字が上限の内側に収まるときは、そのまま残す', () => {
    const text = `${'あ'.repeat(MAX_MESSAGE_LENGTH - 2)}😀あ`;
    expect(clampQuestion(text)).toBe(`${'あ'.repeat(MAX_MESSAGE_LENGTH - 2)}😀`);
  });
});
