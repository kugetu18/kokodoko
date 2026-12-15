import { describe, expect, it } from 'vitest';
import { LlmProviderError } from './errors';

describe('LlmProviderError', () => {
  it('status があれば中立の文言に HTTP ステータスだけを含める', () => {
    const cause = new Error('secret detail: sk-xxxx quota exceeded for org-123');
    const error = new LlmProviderError({ kind: 'rate_limit', status: 429, cause });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(LlmProviderError);
    expect(error.name).toBe('LlmProviderError');
    expect(error.message).toBe('生成サービスの呼び出しに失敗しました（HTTP 429）');
    expect(error.message).not.toContain('secret');
    expect(error.kind).toBe('rate_limit');
    expect(error.status).toBe(429);
    expect(error.cause).toBe(cause);
  });

  it('status が無ければ文言に HTTP を含めず、kind の既定は unknown', () => {
    const error = new LlmProviderError();
    expect(error.message).toBe('生成サービスの呼び出しに失敗しました');
    expect(error.kind).toBe('unknown');
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeUndefined();
  });

  it.each(['rate_limit', 'quota', 'bad_request', 'overloaded', 'timeout', 'unknown'] as const)(
    'kind %s を保持する',
    (kind) => {
      expect(new LlmProviderError({ kind }).kind).toBe(kind);
    },
  );
});
