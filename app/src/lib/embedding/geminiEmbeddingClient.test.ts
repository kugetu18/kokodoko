import { ApiError, type EmbedContentParameters } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DOCUMENT_TIMEOUT_MS,
  DOCUMENT_MAX_RETRIES,
  GEMINI_EMBED_BATCH_SIZE,
  createDefaultGeminiEmbeddingClient,
  createGeminiEmbeddingClient,
  type GenAiEmbedClientLike,
  type GenAiEmbedResponseLike,
} from './geminiEmbeddingClient';
import { EmbeddingError, type EmbeddingErrorKind } from './types';

type EmbedFn = (params: EmbedContentParameters) => Promise<GenAiEmbedResponseLike>;

/** 入力ごとに [長さ, 0, ...] の 3 次元ベクトルを返す偽 SDK。 */
function echoEmbed(dim = 3): EmbedFn {
  return async (params) => {
    const contents = params.contents as string[];
    return { embeddings: contents.map((text) => ({ values: [text.length, ...new Array(dim - 1).fill(0)] })) };
  };
}

function fakeSdk(embedContent: EmbedFn) {
  const spy = vi.fn(embedContent);
  const client: GenAiEmbedClientLike = { models: { embedContent: spy } };
  return { client, spy };
}

function make(embedContent: EmbedFn, extra: Partial<Parameters<typeof createGeminiEmbeddingClient>[0]> = {}) {
  const { client, spy } = fakeSdk(embedContent);
  const sleep = vi.fn(async (_ms: number) => {});
  const embedder = createGeminiEmbeddingClient({
    projectId: 'secret-project-123',
    location: 'global',
    model: 'gemini-embedding-001',
    client,
    sleep,
    ...extra,
  });
  return { embedder, spy, sleep };
}

function apiError(status: number, message = 'boom'): ApiError {
  return new ApiError({ message, status });
}

async function catchError(promise: Promise<unknown>): Promise<EmbeddingError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(EmbeddingError);
    return err as EmbeddingError;
  }
  throw new Error('rejected されませんでした');
}

describe('リクエストの形', () => {
  it('query は model・contents・taskType=RETRIEVAL_QUERY、dimensions 未指定なら outputDimensionality を渡さない', async () => {
    const { embedder, spy } = make(echoEmbed());
    expect(embedder.provider).toBe('gemini');
    expect(embedder.model).toBe('gemini-embedding-001');
    expect(embedder.dimensions).toBeUndefined();
    await embedder.embed(['abc'], 'query');
    const params = spy.mock.calls[0][0];
    expect(params.model).toBe('gemini-embedding-001');
    expect(params.contents).toEqual(['abc']);
    expect(params.config?.taskType).toBe('RETRIEVAL_QUERY');
    expect(params.config).not.toHaveProperty('outputDimensionality');
    expect(params.config?.httpOptions?.timeout).toBe(5_000);
    expect(params.config?.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('document は taskType=RETRIEVAL_DOCUMENT、タイムアウト 15 秒。dimensions 指定時は outputDimensionality を渡す', async () => {
    const { embedder, spy } = make(echoEmbed(4), { dimensions: 4 });
    expect(embedder.dimensions).toBe(4);
    await embedder.embed(['abc'], 'document');
    const params = spy.mock.calls[0][0];
    expect(params.config?.taskType).toBe('RETRIEVAL_DOCUMENT');
    expect(params.config?.outputDimensionality).toBe(4);
    expect(params.config?.httpOptions?.timeout).toBe(15_000);
    expect(DEFAULT_DOCUMENT_TIMEOUT_MS).toBe(15_000);
  });

  it('texts が空なら SDK を呼ばず空配列を返す', async () => {
    const { embedder, spy } = make(echoEmbed());
    await expect(embedder.embed([], 'document')).resolves.toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('バッチ', () => {
  it('既定のバッチ数は 1 で、texts を順に 1 件ずつ呼び、同じ順・件数で返す', async () => {
    expect(GEMINI_EMBED_BATCH_SIZE).toBe(1);
    const { embedder, spy } = make(echoEmbed());
    const result = await embedder.embed(['a', 'bb', 'ccc'], 'document');
    expect(spy.mock.calls.map((call) => call[0].contents)).toEqual([['a'], ['bb'], ['ccc']]);
    expect(result.map((v) => v[0])).toEqual([1, 2, 3]);
  });

  it('batchSize を上げると複数件を 1 リクエストにまとめ、順序を保つ', async () => {
    const { embedder, spy } = make(echoEmbed(), { batchSize: 2 });
    const result = await embedder.embed(['a', 'bb', 'ccc', 'dddd', 'eeeee'], 'document');
    expect(spy.mock.calls.map((call) => call[0].contents)).toEqual([['a', 'bb'], ['ccc', 'dddd'], ['eeeee']]);
    expect(result.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('エラーの分類', () => {
  /** Vertex の 429 の応答本文（SDK の ApiError の message は本文を JSON.stringify したもの）。レートの超過でも RESOURCE_EXHAUSTED。 */
  const VERTEX_429 = JSON.stringify({
    error: {
      code: 429,
      message: 'Resource exhausted. Please try again later.',
      status: 'RESOURCE_EXHAUSTED',
    },
  });
  const cases: Array<[string, unknown, EmbeddingErrorKind, number | undefined]> = [
    ['429', apiError(429, '{"error":{"message":"slow down"}}'), 'rate_limit', 429],
    // 本文に quota / RESOURCE_EXHAUSTED があっても 429 は rate_limit（quota には分けない）
    ['429 + RESOURCE_EXHAUSTED（Vertex）', apiError(429, VERTEX_429), 'rate_limit', 429],
    ['429 + Quota exceeded', apiError(429, 'Quota exceeded for metric'), 'rate_limit', 429],
    ['401', apiError(401), 'auth', 401],
    ['403', apiError(403), 'auth', 403],
    ['400', apiError(400), 'bad_request', 400],
    ['404', apiError(404), 'unknown', 404],
    ['500', apiError(500), 'unknown', 500],
    ['status なし', new Error('fetch failed'), 'unknown', undefined],
    ['AbortError', Object.assign(new Error('aborted'), { name: 'AbortError' }), 'timeout', undefined],
    ['TimeoutError', Object.assign(new Error('timed out'), { name: 'TimeoutError' }), 'timeout', undefined],
  ];

  it.each(cases)('%s → %s（status %s）', async (_label, thrown, kind, status) => {
    // query は再試行しないので 1 回で分類される。
    const { embedder } = make(async () => {
      throw thrown;
    });
    const error = await catchError(embedder.embed(['q'], 'query'));
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.cause).toBe(thrown);
  });

  it('message は中立で、モデル名・プロジェクト ID・SDK の文言を含まない', async () => {
    const { embedder } = make(async () => {
      throw apiError(403, 'permission denied for project secret-project-123 model gemini-embedding-001');
    });
    const error = await catchError(embedder.embed(['q'], 'query'));
    expect(error.message).not.toContain('secret-project-123');
    expect(error.message).not.toContain('gemini-embedding-001');
    expect(error.message).not.toContain('permission denied');
  });

  it('バッチの途中で失敗したらその時点で EmbeddingError（部分結果は返さない）', async () => {
    let n = 0;
    const { embedder, spy } = make(async (params) => {
      if (++n === 2) throw apiError(400);
      return echoEmbed()(params);
    });
    const error = await catchError(embedder.embed(['a', 'b', 'c'], 'query'));
    expect(error.kind).toBe('bad_request');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('タイムアウト', () => {
  it('応答が来なければ EmbeddingError(timeout) にして、SDK へ渡した AbortSignal も中断する', async () => {
    const { embedder, spy } = make(() => new Promise<GenAiEmbedResponseLike>(() => {}), {
      timeoutMs: { query: 10, document: 10 },
    });
    const error = await catchError(embedder.embed(['q'], 'query'));
    expect(error.kind).toBe('timeout');
    expect(spy.mock.calls[0][0].config?.abortSignal?.aborted).toBe(true);
    expect(spy.mock.calls[0][0].config?.httpOptions?.timeout).toBe(10);
  });

  it('timeout は document でも再試行しない', async () => {
    const { embedder, spy, sleep } = make(() => new Promise<GenAiEmbedResponseLike>(() => {}), {
      timeoutMs: { query: 10, document: 10 },
    });
    const error = await catchError(embedder.embed(['d'], 'document'));
    expect(error.kind).toBe('timeout');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('再試行', () => {
  it('query は 429 でも再試行しない', async () => {
    const { embedder, spy, sleep } = make(async () => {
      throw apiError(429);
    });
    const error = await catchError(embedder.embed(['q'], 'query'));
    expect(error.kind).toBe('rate_limit');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('document は 429 / 5xx を最大 1 回再試行し（計 2 回）、retryBaseDelayMs だけ待つ', async () => {
    expect(DOCUMENT_MAX_RETRIES).toBe(1);
    const { embedder, spy, sleep } = make(
      async () => {
        throw apiError(503);
      },
      { retryBaseDelayMs: 100 },
    );
    const error = await catchError(embedder.embed(['d'], 'document'));
    expect(error.kind).toBe('unknown');
    expect(error.status).toBe(503);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([100]);
  });

  it('document は 429 → 成功 で結果を返す', async () => {
    let n = 0;
    const { embedder, spy } = make(async (params) => {
      if (++n === 1) throw apiError(429);
      return echoEmbed()(params);
    });
    await expect(embedder.embed(['abcd'], 'document')).resolves.toEqual([[4, 0, 0]]);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('document は 429 → 500 なら再試行を使い切り、最後の status で失敗する', async () => {
    let n = 0;
    const { embedder, spy } = make(async () => {
      throw apiError(++n === 1 ? 429 : 500);
    });
    const error = await catchError(embedder.embed(['d'], 'document'));
    expect(error).toMatchObject({ kind: 'unknown', status: 500 });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403])('document でも %i は再試行しない', async (status) => {
    const { embedder, spy } = make(async () => {
      throw apiError(status);
    });
    await catchError(embedder.embed(['d'], 'document'));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('再試行の回数はリクエスト（バッチ）ごとに数える', async () => {
    const failed = new Set<string>();
    const { embedder, spy } = make(async (params) => {
      const text = (params.contents as string[])[0];
      if (!failed.has(text)) {
        failed.add(text);
        throw apiError(503);
      }
      return echoEmbed()(params);
    });
    const result = await embedder.embed(['a', 'bb'], 'document');
    expect(result.map((v) => v[0])).toEqual([1, 2]);
    expect(spy).toHaveBeenCalledTimes(4);
  });
});

describe('応答の検証', () => {
  const unknownCases: Array<[string, GenAiEmbedResponseLike]> = [
    ['embeddings なし', {}],
    ['件数が違う', { embeddings: [{ values: [1] }, { values: [2] }] }],
    ['values なし', { embeddings: [{}] }],
    ['values が空', { embeddings: [{ values: [] }] }],
    ['values に数値以外', { embeddings: [{ values: [1, 'x'] }] }],
  ];

  it.each(unknownCases)('%s → unknown', async (_label, response) => {
    const { embedder } = make(async () => response);
    const error = await catchError(embedder.embed(['a'], 'query'));
    expect(error.kind).toBe('unknown');
  });

  it('dimensions 指定時は長さが一致しなければ unknown', async () => {
    const { embedder } = make(async () => ({ embeddings: [{ values: [1, 2, 3] }] }), { dimensions: 4 });
    const error = await catchError(embedder.embed(['a'], 'query'));
    expect(error.kind).toBe('unknown');
  });

  it('dimensions 未指定なら長さは問わない', async () => {
    const { embedder } = make(async () => ({ embeddings: [{ values: [1, 2, 3] }] }));
    await expect(embedder.embed(['a'], 'query')).resolves.toEqual([[1, 2, 3]]);
  });

  it('検証エラーは再試行しない', async () => {
    const { embedder, spy } = make(async () => ({ embeddings: [{ values: [] }] }));
    await catchError(embedder.embed(['a'], 'document'));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('createDefaultGeminiEmbeddingClient', () => {
  it('実 SDK を生成してクライアントを返す（通信しない）', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const embedder = createDefaultGeminiEmbeddingClient({
        projectId: 'p',
        location: 'global',
        model: 'gemini-embedding-001',
        dimensions: 768,
      });
      expect(embedder).toMatchObject({ provider: 'gemini', model: 'gemini-embedding-001', dimensions: 768 });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
