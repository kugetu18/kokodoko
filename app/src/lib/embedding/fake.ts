/**
 * EmbeddingClient の偽実装（テスト専用。本番のコードからは import しない）。
 *
 * 外部への接続はせず、env も読まない。同じ入力には同じベクトルを返す（purpose には依存しない）。
 * ベクトルは「文字列のハッシュ由来の成分（小さい値）」+「概念グループ専用の軸（大きな重み）」でできている。
 * concepts の各グループ（例 [['トイレ','お手洗い','化粧室']]）に含まれる語をテキストが含むと、
 * そのグループの軸に大きな重みを足すので、言い換え同士のコサイン類似度が高くなる。
 * 次元は「基本次元（dimensions、既定 8）+ concepts のグループ数」。
 */
import { EmbeddingError, type EmbeddingClient, type EmbeddingErrorKind, type EmbeddingPurpose } from './types';

export interface FakeEmbeddingOptions {
  model?: string;
  /** 基本の次元数（ハッシュ由来の成分）。既定 8。概念の軸はこれとは別に末尾へ足す。 */
  dimensions?: number;
  /** 言い換えのグループ。グループ内のどの語を含んでも、そのグループの軸に同じ重みを足す。 */
  concepts?: string[][];
}

export interface FakeEmbeddingCall {
  texts: string[];
  purpose: EmbeddingPurpose;
}

export interface FakeEmbeddingClient extends EmbeddingClient {
  /** 受け取った embed 呼び出しの記録。 */
  readonly calls: FakeEmbeddingCall[];
  /** 次の embed を EmbeddingError(kind) で失敗させる（1 回だけ）。 */
  failNext(kind: EmbeddingErrorKind): void;
}

const DEFAULT_DIMENSIONS = 8;
/** 概念の軸に足す重み。ハッシュ由来の成分（-0.5〜0.5）より十分大きい。 */
const CONCEPT_WEIGHT = 10;

/** FNV-1a 32bit。 */
function fnv1a(text: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function createFakeEmbeddingClient(options: FakeEmbeddingOptions = {}): FakeEmbeddingClient {
  const baseDimensions = options.dimensions ?? DEFAULT_DIMENSIONS;
  const concepts = options.concepts ?? [];
  const calls: FakeEmbeddingCall[] = [];
  let pendingFailure: EmbeddingErrorKind | null = null;

  function vectorOf(text: string): number[] {
    const vector: number[] = [];
    for (let i = 0; i < baseDimensions; i++) {
      vector.push(fnv1a(text, i + 1) / 0xffffffff - 0.5);
    }
    for (const group of concepts) {
      vector.push(group.some((word) => word !== '' && text.includes(word)) ? CONCEPT_WEIGHT : 0);
    }
    return vector;
  }

  return {
    provider: 'gemini',
    model: options.model ?? 'fake-embedding',
    dimensions: baseDimensions + concepts.length,
    calls,
    failNext(kind) {
      pendingFailure = kind;
    },
    async embed(texts, purpose) {
      calls.push({ texts: [...texts], purpose });
      if (pendingFailure !== null) {
        const kind = pendingFailure;
        pendingFailure = null;
        throw new EmbeddingError(kind, `fake embedding failure: ${kind}`);
      }
      return texts.map(vectorOf);
    },
  };
}
