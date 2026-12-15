/**
 * EmbeddingClient の Gemini（Vertex AI, `@google/genai`）アダプタ。
 *
 * `@google/genai` を import するのは lib/embedding 配下ではこのファイル（とそのテスト）だけ。
 *
 * - リクエスト: `models.embedContent({ model, contents, config: { taskType, outputDimensionality? } })`。
 *   taskType は purpose から写す（query → RETRIEVAL_QUERY、document → RETRIEVAL_DOCUMENT）。
 *   outputDimensionality は dimensions が指定されたときだけ渡す（未指定はモデル既定）。
 * - バッチ: 1 リクエストの入力数は GEMINI_EMBED_BATCH_SIZE。texts が多ければ順に呼び、同じ順・件数で返す。
 * - タイムアウト: query 5 秒 / document 15 秒（呼び出しごと。httpOptions.timeout と AbortSignal の両方を渡し、
 *   SDK が応答しない場合に備えて Promise.race でも打ち切る）。
 * - 再試行: query は 0 回。document は HTTP 429 / 5xx に限り最大 1 回（待ち 500 ms）。
 *   timeout・401/403・400 は再試行しない。
 *   document 1 件の最悪の所要時間 ≒ 15 秒 × 2 回 ＋ 0.5 秒 ≒ 31 秒（管理画面の登録は route の中で同期的に埋め込むので、
 *   Cloud Run のリクエストタイムアウト 60 秒に収める）。
 * - 分類: 429 は rate_limit（Vertex の 429 はレートの超過でも本文に RESOURCE_EXHAUSTED を含むので、本文では
 *   quota に分けない）、401/403 は auth、400 は bad_request、打ち切りは timeout、それ以外は unknown。
 * - 失敗は EmbeddingError。message は中立な文言（モデル名・プロジェクト ID を含めない）で、詳細は cause、
 *   HTTP ステータスが分かれば status に入れる（ログでの切り分け用）。
 */
import { GoogleGenAI, type EmbedContentParameters } from '@google/genai';
import { statusOf } from '@/lib/sdkError';
import {
  EmbeddingError,
  type EmbeddingClient,
  type EmbeddingErrorKind,
  type EmbeddingPurpose,
} from './types';

/**
 * 1 リクエストあたりの入力数。
 * Vertex AI の文書で上限が「250 件」と「1 件」で食い違っているため、まず 1 で始め、実測で増やす。
 * gemini-embedding-001 以外の Gemini 埋め込みモデル（-2 など）は SDK が embedContent API に回し、2 件以上を
 * 渡すと素の Error（status なし）で失敗するので、上げるときはモデル別にする。
 */
export const GEMINI_EMBED_BATCH_SIZE = 1;

/** 既定のタイムアウト（ミリ秒）。 */
export const DEFAULT_QUERY_TIMEOUT_MS = 5_000;
export const DEFAULT_DOCUMENT_TIMEOUT_MS = 15_000;

/** document の再試行回数（429 / 5xx のときだけ）。query は 0 回。 */
export const DOCUMENT_MAX_RETRIES = 1;
/** 指数バックオフの初期待ち時間（ミリ秒）。n 回目の再試行の前に base * 2^(n-1) 待つ。 */
const DEFAULT_RETRY_BASE_DELAY_MS = 500;

const TASK_TYPE: Readonly<Record<EmbeddingPurpose, string>> = {
  query: 'RETRIEVAL_QUERY',
  document: 'RETRIEVAL_DOCUMENT',
};

/** embedContent の応答のうち、このアダプタが読む部分。 */
export interface GenAiEmbedResponseLike {
  embeddings?: ReadonlyArray<{ values?: unknown }>;
}

/** SDK（GoogleGenAI）のうち、このアダプタが使う部分。本物の GoogleGenAI も代入できる。 */
export interface GenAiEmbedClientLike {
  models: {
    embedContent(params: EmbedContentParameters): Promise<GenAiEmbedResponseLike>;
  };
}

export interface GeminiEmbeddingClientOptions {
  projectId: string;
  location: string;
  model: string;
  /** EMBEDDING_DIMENSIONS。指定時は outputDimensionality に渡し、応答の長さも検証する。 */
  dimensions?: number;
  /** テスト用に SDK を差し替える口。 */
  client?: GenAiEmbedClientLike;
  timeoutMs?: { query?: number; document?: number };
  /** 1 リクエストの入力数。既定は GEMINI_EMBED_BATCH_SIZE。 */
  batchSize?: number;
  /** 再試行前の待機。テストで即時に差し替える。 */
  sleep?: (ms: number) => Promise<void>;
  /** 指数バックオフの初期待ち時間（ミリ秒）。 */
  retryBaseDelayMs?: number;
}

export type DefaultGeminiEmbeddingClientOptions = Omit<GeminiEmbeddingClientOptions, 'client'>;

const NEUTRAL_MESSAGE: Readonly<Record<EmbeddingErrorKind, string>> = {
  rate_limit: '埋め込みサービスの呼び出しが多すぎます',
  quota: '埋め込みサービスの利用上限に達しました',
  auth: '埋め込みサービスの認証に失敗しました',
  bad_request: '埋め込みサービスへのリクエストが不正です',
  timeout: '埋め込みサービスの呼び出しがタイムアウトしました',
  unknown: '埋め込みサービスの呼び出しに失敗しました',
};

/** 打ち切りタイマーが発火したことを表す内部用の印。 */
class TimeoutMarker extends Error {}

interface ClassifiedFailure {
  kind: EmbeddingErrorKind;
  status: number | undefined;
}

function isTimeoutLike(err: unknown): boolean {
  if (err instanceof TimeoutMarker) return true;
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * SDK の例外 → 分類。429 は rate_limit、401/403 は auth、400 は bad_request。
 * 429 を本文（quota / RESOURCE_EXHAUSTED）で quota に分けない: Vertex の 429 はレートの超過でも
 * "status":"RESOURCE_EXHAUSTED" を含み、ログで「再試行しても直らない」と誤読されるため。
 * quota は EmbeddingErrorKind に残す（他のベンダー用）。
 */
function classify(err: unknown): ClassifiedFailure {
  if (isTimeoutLike(err)) return { kind: 'timeout', status: undefined };
  const status = statusOf(err);
  if (status === 429) return { kind: 'rate_limit', status };
  if (status === 401 || status === 403) return { kind: 'auth', status };
  if (status === 400) return { kind: 'bad_request', status };
  return { kind: 'unknown', status };
}

function isRetryableStatus(status: number | undefined): boolean {
  return status !== undefined && (status === 429 || status >= 500);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createGeminiEmbeddingClient(options: GeminiEmbeddingClientOptions): EmbeddingClient {
  const { model, dimensions } = options;
  const sdk = options.client;
  if (!sdk) {
    throw new Error('createGeminiEmbeddingClient: client が必要です（本番は createDefaultGeminiEmbeddingClient を使う）');
  }
  const batchSize = options.batchSize ?? GEMINI_EMBED_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
    throw new Error('createGeminiEmbeddingClient: batchSize は正の整数で指定してください');
  }
  const timeouts: Record<EmbeddingPurpose, number> = {
    query: options.timeoutMs?.query ?? DEFAULT_QUERY_TIMEOUT_MS,
    document: options.timeoutMs?.document ?? DEFAULT_DOCUMENT_TIMEOUT_MS,
  };
  const maxRetries: Record<EmbeddingPurpose, number> = { query: 0, document: DOCUMENT_MAX_RETRIES };
  const sleep = options.sleep ?? defaultSleep;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;

  /** 1 リクエスト（タイムアウト付き）。成功すれば検証済みのベクトルを返す。 */
  async function requestOnce(chunk: readonly string[], purpose: EmbeddingPurpose): Promise<number[][]> {
    const timeoutMs = timeouts[purpose];
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new TimeoutMarker(`timeout after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    const params: EmbedContentParameters = {
      model,
      contents: [...chunk],
      config: {
        taskType: TASK_TYPE[purpose],
        httpOptions: { timeout: timeoutMs },
        abortSignal: controller.signal,
        ...(dimensions !== undefined ? { outputDimensionality: dimensions } : {}),
      },
    };
    try {
      const call = sdk!.models.embedContent(params);
      // timeoutPromise が先に reject したとき、call の後続の reject が未処理にならないようにする。
      call.catch(() => {});
      return validate(await Promise.race([call, timeoutPromise]), chunk.length);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** 応答の検証。違えば EmbeddingError('unknown')。 */
  function validate(response: GenAiEmbedResponseLike, expectedCount: number): number[][] {
    const embeddings = response?.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== expectedCount) {
      throw new EmbeddingError('unknown', NEUTRAL_MESSAGE.unknown, {
        cause: new Error(
          `embeddings の件数が入力と一致しません（期待 ${expectedCount}、実際 ${Array.isArray(embeddings) ? embeddings.length : 'なし'}）`,
        ),
      });
    }
    return embeddings.map((embedding, i) => {
      const values = embedding?.values;
      if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === 'number')) {
        throw new EmbeddingError('unknown', NEUTRAL_MESSAGE.unknown, {
          cause: new Error(`embeddings[${i}].values が数値の非空配列ではありません`),
        });
      }
      if (dimensions !== undefined && values.length !== dimensions) {
        throw new EmbeddingError('unknown', NEUTRAL_MESSAGE.unknown, {
          cause: new Error(`embeddings[${i}] の次元が一致しません（期待 ${dimensions}、実際 ${values.length}）`),
        });
      }
      return values as number[];
    });
  }

  async function requestWithRetry(chunk: readonly string[], purpose: EmbeddingPurpose): Promise<number[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await requestOnce(chunk, purpose);
      } catch (err) {
        if (err instanceof EmbeddingError) throw err;
        const failure = classify(err);
        if (attempt < maxRetries[purpose] && isRetryableStatus(failure.status)) {
          await sleep(retryBaseDelayMs * 2 ** attempt);
          continue;
        }
        throw new EmbeddingError(failure.kind, NEUTRAL_MESSAGE[failure.kind], {
          cause: err,
          ...(failure.status !== undefined ? { status: failure.status } : {}),
        });
      }
    }
  }

  return {
    provider: 'gemini',
    model,
    ...(dimensions !== undefined ? { dimensions } : {}),
    async embed(texts: readonly string[], purpose: EmbeddingPurpose): Promise<number[][]> {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        out.push(...(await requestWithRetry(texts.slice(i, i + batchSize), purpose)));
      }
      return out;
    },
  };
}

/** 本番用: Vertex AI 経由の GoogleGenAI（認証は ADC）でクライアントを作る（env は呼び出し側が読む）。 */
export function createDefaultGeminiEmbeddingClient(options: DefaultGeminiEmbeddingClientOptions): EmbeddingClient {
  return createGeminiEmbeddingClient({
    ...options,
    client: new GoogleGenAI({
      vertexai: true,
      project: options.projectId,
      location: options.location,
    }),
  });
}
