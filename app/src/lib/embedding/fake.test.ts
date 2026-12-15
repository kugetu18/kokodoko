import { describe, expect, it } from 'vitest';
import { createFakeEmbeddingClient } from './fake';
import { EmbeddingError } from './types';

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
}

describe('createFakeEmbeddingClient', () => {
  it('同じ入力には同じベクトルを返し、違う入力には違うベクトルを返す（既定 8 次元）', async () => {
    const client = createFakeEmbeddingClient();
    const [a1, b] = await client.embed(['こんにちは', '駐車場'], 'document');
    const [a2] = await client.embed(['こんにちは'], 'query');
    expect(a1).toHaveLength(8);
    expect(a1).toEqual(a2);
    expect(a1).not.toEqual(b);
    expect(client.dimensions).toBe(8);
    expect(client.provider).toBe('gemini');
  });

  it('texts と同じ順・同じ件数で返す。dimensions を指定できる', async () => {
    const client = createFakeEmbeddingClient({ dimensions: 4, model: 'm' });
    const result = await client.embed(['a', 'b', 'c'], 'document');
    expect(result).toHaveLength(3);
    expect(result.every((v) => v.length === 4)).toBe(true);
    expect(client.model).toBe('m');
    await expect(client.embed([], 'query')).resolves.toEqual([]);
  });

  it('概念辞書があると言い換えが近く、無関係な文は遠い', async () => {
    const client = createFakeEmbeddingClient({
      concepts: [['トイレ', 'お手洗い', '化粧室'], ['駐車場', 'パーキング']],
    });
    const [a, b, c] = await client.embed(['トイレはどこですか', '化粧室の場所を教えて', '駐車場は無料ですか'], 'query');
    expect(a).toHaveLength(client.dimensions ?? -1);
    expect(cosine(a, b)).toBeGreaterThan(0.95);
    expect(cosine(a, c)).toBeLessThan(0.3);
  });

  it('failNext(kind) は次の embed だけを EmbeddingError(kind) で失敗させる', async () => {
    const client = createFakeEmbeddingClient();
    client.failNext('rate_limit');
    const error = await client.embed(['x'], 'query').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(EmbeddingError);
    expect((error as EmbeddingError).kind).toBe('rate_limit');
    await expect(client.embed(['x'], 'query')).resolves.toHaveLength(1);
  });

  it('calls に { texts, purpose } を記録する（失敗した呼び出しも含む）', async () => {
    const client = createFakeEmbeddingClient();
    await client.embed(['a', 'b'], 'document');
    client.failNext('timeout');
    await client.embed(['q'], 'query').catch(() => {});
    expect(client.calls).toEqual([
      { texts: ['a', 'b'], purpose: 'document' },
      { texts: ['q'], purpose: 'query' },
    ]);
  });
});
