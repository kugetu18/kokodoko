/**
 * 概念辞書による偽の EmbeddingClient（テスト用。vitest には依存しない）。
 *
 * 辞書の各行（例: [トイレ, お手洗い, 化粧室]）を 1 つの軸に写し、テキストに含まれる語の数をその軸の値にする。
 * 最後の軸は常に 0.1（ゼロベクトルを避けるための偏り）。次元は「辞書の行数 + 1」。
 * 呼び出しは calls に記録する。failNext で次の 1 回だけ EmbeddingError を投げる。
 */
import { EmbeddingError } from '@/lib/embedding/types';
import type { EmbeddingClient, EmbeddingErrorKind, EmbeddingPurpose } from '@/lib/embedding/types';

export const DEFAULT_CONCEPTS: readonly (readonly string[])[] = [
  ['トイレ', 'お手洗い', '化粧室'],
  ['駐車場', 'パーキング', '駐車'],
  ['料金', '値段', '円'],
  ['閉館', '営業時間', '閉まる'],
  ['売店', 'ショップ', 'お土産'],
];

export interface ConceptEmbeddingOptions {
  model?: string;
  /** 指定すると dimensions として公開する（実際の次元は辞書の行数 + 1）。 */
  dimensions?: number;
  concepts?: readonly (readonly string[])[];
}

export type ConceptEmbeddingClient = EmbeddingClient & {
  calls: Array<{ texts: string[]; purpose: EmbeddingPurpose }>;
  failNext(kind?: EmbeddingErrorKind): void;
};

export function createConceptEmbeddingClient(options: ConceptEmbeddingOptions = {}): ConceptEmbeddingClient {
  const concepts = options.concepts ?? DEFAULT_CONCEPTS;
  const failures: EmbeddingErrorKind[] = [];
  const calls: ConceptEmbeddingClient['calls'] = [];

  function vectorOf(text: string): number[] {
    const t = text.normalize('NFKC').toLowerCase();
    const v = concepts.map((words) =>
      words.reduce((n, w) => n + (t.includes(w.normalize('NFKC').toLowerCase()) ? 1 : 0), 0),
    );
    v.push(0.1);
    return v;
  }

  return {
    provider: 'gemini',
    model: options.model ?? 'concept-test-model',
    ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {}),
    calls,
    async embed(texts, purpose) {
      calls.push({ texts: [...texts], purpose });
      const kind = failures.shift();
      if (kind !== undefined) throw new EmbeddingError(kind, `concept embedding: ${kind}`);
      return texts.map(vectorOf);
    },
    failNext(kind = 'unknown') {
      failures.push(kind);
    },
  };
}
