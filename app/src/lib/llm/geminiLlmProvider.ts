/**
 * LlmProvider の Gemini（Vertex AI, `@google/genai`）アダプタ。
 *
 * `@google/genai` を import するのは lib/llm 配下ではこのファイル（とそのテスト）だけ。
 *
 * Context Cache:
 *   - `cacheablePrefix` を受け取ると、systemInstruction と prefix.text を Gemini の
 *     cachedContents に載せて使い回す。表はインスタンス単位の Map（プロセス内メモリのみ。
 *     インスタンス間では共有しない）で、有効期限はローカルの `createdAt + ttlSeconds` だけで
 *     判定する（Gemini 側の実際の期限は確認しない）。TTL の既定値は 3600 秒。
 *   - 表の項目は、キャッシュを新しく作る前に、期限切れのものをすべて消す（鍵の種類が増えても表が増え続けない）。
 *   - 鍵は `${prefix.key}:${sha256(systemInstruction + '\0' + text)}:m${model}`。
 *     呼び出し側の鍵（例 `area:{areaId}:v{revision}`）に前置内容のハッシュとモデル名を足し、
 *     同じ呼び出し側の鍵でも前置内容（現在地やエリア名など）が違えば別のキャッシュとして扱う。
 *   - 作成に失敗したら（例外・name なし）warn ログ（`chat.cache_create_failed` /
 *     `chat.cache_create_no_name`）を出し、`${text}\n\n${prompt}` を 1 つの入力として
 *     systemInstruction 付きで送る（通常入力へのフォールバック）。
 *     イベント名が chat の名前空間なのは、既存のログ検索・ダッシュボードとの互換のため。
 *   - 作成の失敗は鍵ごとに覚え、覚えている間は作成を試さずに通常入力で送る（状態 skipped_recent_failure。
 *     warn は出さない）。鍵に前置内容のハッシュが入るので、内容が変われば別の鍵になり、また作成を試す。
 *     覚える長さ: HTTP 400（INVALID_ARGUMENT。内容が最小トークン数に届かないなど、やり直しても結果が
 *     変わらない失敗）はキャッシュの TTL と同じ長さ。それ以外（403・429・5xx・通信の失敗・時間切れ・name なし）は
 *     CACHE_FAILURE_SHORT_MS。表は CACHE_FAILURE_MAX_ENTRIES 件までで、超えたら古いものから捨てる。
 *   - 作成の応答を待つのは CACHE_CREATE_WAIT_MS まで（応答の速さを優先する）。待ちきれなければ短い失敗として
 *     覚え、warn `chat.cache_create_timeout` を出して通常入力で送る。作成そのものは中断せず
 *     CACHE_CREATE_ABORT_MS まで続け、結果が出たら覚え直す（400 なら長い失敗、成功なら表に載せる）。
 *     400 の応答が返るまでに長くかかることがあり、待ちの打ち切りで中断すると「やり直しても変わらない失敗」を
 *     見分けられず、短い間隔で作成を繰り返してしまうため。
 *     ただし、裏で続く作成の結果の反映は保証しない（できれば反映する）。要求の処理中だけ CPU が割り当てられる
 *     実行環境では、応答を返した後の処理が次の要求まで進まないことがあり、その間に打ち切りの時間を過ぎると
 *     短い失敗の記憶のままになる。そのときは数分おきに、最大 CACHE_CREATE_WAIT_MS の待ちが起きうる。
 *   - 判定の順は「有効なキャッシュ → 進行中の作成 → 最近の失敗」。同じ鍵の作成が進行中なら（待ちを打ち切った
 *     後に裏で続いている作成を含む）、別の要求は待たずに通常入力で送る（状態 skipped_in_flight）。
 *     待つと応答がその分（最大 CACHE_CREATE_WAIT_MS）遅れ、キャッシュの有無は回答の内容を変えないため。
 *   - キャッシュ参照時に Gemini 側で先に消えていた場合の再試行はしない（例外はそのまま投げる）。
 *
 * 時間切れ:
 *   - `request.timeoutMs` があれば、generate 1 回（作成の待ちを含む）をその時間までで打ち切る。作成の待ちは
 *     min(CACHE_CREATE_WAIT_MS, timeoutMs)、generateContent には残りの時間を `httpOptions.timeout` と
 *     `abortSignal` の両方で渡し、SDK が応じない場合に備えて Promise.race でも打ち切る。
 *     SDK（@google/genai）は Node の fetch で送り、中断すると fetch が name が AbortError の DOMException を投げ、
 *     接続も閉じられる。再試行はしない（SDK も retryOptions を渡さなければ再試行しない）。
 *   - 時間切れは kind が 'timeout' の LlmProviderError にして投げる。それ以外の例外はそのまま投げる。
 *   - `request.timeoutMs` が無ければ generateContent に時間切れを付けない（従来どおり）。
 *
 * thinking:
 *   - `thinking` を受け取ると、通常経路・フォールバック・キャッシュ経路のすべての generateContent の
 *     `config.thinkingConfig` に載せる（caches.create には載せない）。省略時は thinkingConfig を送らない
 *     （モデルの既定に任せる）。
 *   - Context Cache（cachedContent）と thinkingConfig の併用可否は公式に記述が無く、未確認
 *     （実 API で確かめる。通らなければ generateContent の例外がそのまま投げられる）。
 */
import { createHash } from 'node:crypto';
import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type CreateCachedContentParameters,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type Schema,
  type ThinkingConfig,
} from '@google/genai';
import { logger } from '@/lib/logger';
import { statusOf } from '@/lib/sdkError';
import { toGeminiThinking, type GeminiThinking } from './effort';
import { LlmProviderError } from './errors';
import { callWithTimeout, isTimeoutLike } from './timeout';
import type {
  CacheablePrefix,
  FinishReason,
  GenerateRequest,
  GenerateResult,
  JsonSchema,
  LlmEffort,
  LlmProvider,
  PrefixCacheStatus,
  TokenUsage,
} from './types';

/** 既定の TTL（秒）。 */
const DEFAULT_PREFIX_CACHE_TTL_SECONDS = 3600;

/** caches.create の応答を待つ上限（ミリ秒）。超えたら待たずに通常入力で送る。 */
export const CACHE_CREATE_WAIT_MS = 5_000;
/** caches.create そのものを中断するまでの時間（ミリ秒）。待ちを打ち切った後も、結果を覚えるためにここまで続ける。 */
export const CACHE_CREATE_ABORT_MS = 30_000;
/** やり直せば変わりうる作成の失敗（403・429・5xx・通信の失敗・時間切れ・name なし）を覚える長さ（ミリ秒）。 */
export const CACHE_FAILURE_SHORT_MS = 5 * 60_000;
/** 作成の失敗を覚える表の件数の上限。超えたら古いものから捨てる。 */
export const CACHE_FAILURE_MAX_ENTRIES = 100;
/** やり直しても結果が変わらない失敗（内容が最小トークン数に届かないなど）の HTTP ステータス。 */
const PERMANENT_FAILURE_STATUS = 400;

/**
 * cachedContents の displayName を切り詰める長さ（128 文字）。公式仕様は未確認。
 * 実際の上限を超えていれば作成に失敗し、通常入力に切り替わる。
 */
const DISPLAY_NAME_MAX_LENGTH = 128;

/** generateContent の応答のうち、このアダプタが読む部分。 */
export interface GenAiResponseLike {
  readonly text?: string;
  candidates?: ReadonlyArray<{ finishReason?: string }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    toolUsePromptTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
}

/** SDK（GoogleGenAI）のうち、このアダプタが使う部分。本物の GoogleGenAI も代入できる。 */
export interface GenAiClientLike {
  models: {
    generateContent(params: GenerateContentParameters): Promise<GenAiResponseLike>;
  };
  caches: {
    create(params: CreateCachedContentParameters): Promise<{ name?: string }>;
  };
}

export interface GeminiLlmProviderOptions {
  client: GenAiClientLike;
  model: string;
  /** 現在時刻（ミリ秒）。TTL 判定のテスト用に差し替えられる。既定は Date.now。 */
  now?: () => number;
  /** キャッシュの表。テストで中身を確かめるために外から渡せる。既定はインスタンスごとの新しい Map。 */
  cacheTable?: Map<string, PrefixCacheEntry>;
  /** 作成の失敗を覚える表。テストで中身を確かめるために外から渡せる。既定はインスタンスごとの新しい Map。 */
  cacheFailureTable?: Map<string, PrefixCacheFailure>;
  /** thinking の設定（`toGeminiThinking` の結果）。省略時は thinkingConfig を送らない。 */
  thinking?: GeminiThinking;
}

/** キャッシュの表の 1 項目。 */
export interface PrefixCacheEntry {
  name: string;
  createdAt: number;
  ttlSeconds: number;
}

/** 作成の失敗を覚える表の 1 項目。retryAt（ミリ秒の時刻）になるまで、同じ鍵では作成を試さない。 */
export interface PrefixCacheFailure {
  retryAt: number;
  /** true は HTTP 400（やり直しても結果が変わらない失敗）。ログ用。 */
  permanent: boolean;
}

function isAlive(entry: PrefixCacheEntry, at: number): boolean {
  return at - entry.createdAt < entry.ttlSeconds * 1000;
}

interface PrefixCacheOutcome {
  status: PrefixCacheStatus;
  ref: string | null;
}

/** 待ちの打ち切りを表す内部用の印（作成の結果とは区別する）。 */
const WAIT_EXPIRED = Symbol('wait-expired');

/** promise を ms まで待つ。間に合わなければ WAIT_EXPIRED（promise は reject しない前提）。 */
async function waitAtMost<T>(promise: Promise<T>, ms: number): Promise<T | typeof WAIT_EXPIRED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<typeof WAIT_EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(WAIT_EXPIRED), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** JsonSchema → `@google/genai` の responseSchema（Type ベース）。 */
export function toGenAiSchema(schema: JsonSchema): Schema {
  switch (schema.type) {
    case 'string':
      return { type: Type.STRING };
    case 'boolean':
      return { type: Type.BOOLEAN };
    case 'number':
      return { type: Type.NUMBER };
    case 'integer':
      return { type: Type.INTEGER };
    case 'array':
      return { type: Type.ARRAY, items: toGenAiSchema(schema.items) };
    case 'object': {
      const properties: Record<string, Schema> = {};
      for (const [name, child] of Object.entries(schema.properties)) {
        properties[name] = toGenAiSchema(child);
      }
      const out: Schema = { type: Type.OBJECT, properties };
      if (schema.required) out.required = [...schema.required];
      return out;
    }
  }
}

/** GeminiThinking の thinkingLevel（文字列）→ SDK の ThinkingLevel 列挙（値は同名の文字列）。 */
const GEN_AI_THINKING_LEVEL: Readonly<Record<'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH', ThinkingLevel>> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

/** GeminiThinking → `@google/genai` の thinkingConfig。budget と level のどちらか一方だけを入れる。 */
export function toGenAiThinkingConfig(thinking: GeminiThinking): ThinkingConfig {
  if ('thinkingBudget' in thinking) return { thinkingBudget: thinking.thinkingBudget };
  return { thinkingLevel: GEN_AI_THINKING_LEVEL[thinking.thinkingLevel] };
}

export function toFinishReason(value: string | undefined): FinishReason | null {
  if (value == null) return null;
  switch (value) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
      return 'safety';
    default:
      return 'other';
  }
}

export function toTokenUsage(usage: GenAiResponseLike['usageMetadata']): TokenUsage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.promptTokenCount ?? 0,
    outputTokens: usage.candidatesTokenCount ?? 0,
    reasoningTokens: usage.thoughtsTokenCount ?? 0,
    toolInputTokens: usage.toolUsePromptTokenCount ?? 0,
    cachedInputTokens: usage.cachedContentTokenCount ?? 0,
    totalTokens: usage.totalTokenCount ?? 0,
  };
}

/** アダプタ内部で使う実際のキャッシュ鍵。前置内容のハッシュとモデル名を足す。 */
export function buildPrefixCacheKey(
  prefixKey: string,
  systemInstruction: string | undefined,
  text: string,
  model: string,
): string {
  const digest = createHash('sha256')
    .update(`${systemInstruction ?? ''}\0${text}`, 'utf8')
    .digest('hex');
  return `${prefixKey}:${digest}:m${model}`;
}

function userContents(text: string): Content[] {
  return [{ role: 'user', parts: [{ text }] }];
}

export function createGeminiLlmProvider(options: GeminiLlmProviderOptions): LlmProvider {
  const { client, model } = options;
  const now = options.now ?? Date.now;
  const cacheMap = options.cacheTable ?? new Map<string, PrefixCacheEntry>();
  const failures = options.cacheFailureTable ?? new Map<string, PrefixCacheFailure>();
  /** 進行中の作成（鍵ごと）。同じ鍵の作成を重ねて呼ばないために使う。中の Promise は reject しない。 */
  const inFlight = new Map<string, Promise<PrefixCacheOutcome>>();
  const thinkingConfig = options.thinking ? toGenAiThinkingConfig(options.thinking) : undefined;

  /** 期限切れの項目をすべて消す（Map は走査中の削除が安全）。 */
  function sweepExpired(at: number): void {
    for (const [key, entry] of cacheMap) {
      if (!isAlive(entry, at)) cacheMap.delete(key);
    }
  }

  /**
   * 作成の失敗を覚え、同じ鍵で作成を試さない長さ（ミリ秒）を返す。
   * 期限の過ぎた項目を消し、件数が上限を超えたら古いもの（先に入れたもの）から捨てる。
   */
  function rememberFailure(key: string, permanent: boolean, ttlSeconds: number): number {
    const at = now();
    const skipMs = permanent ? ttlSeconds * 1000 : CACHE_FAILURE_SHORT_MS;
    for (const [k, failure] of failures) {
      if (failure.retryAt <= at) failures.delete(k);
    }
    // 入れ直して、この鍵を最も新しい項目にする（Map は挿入順を保つ）。
    failures.delete(key);
    failures.set(key, { retryAt: at + skipMs, permanent });
    for (const oldest of failures.keys()) {
      if (failures.size <= CACHE_FAILURE_MAX_ENTRIES) break;
      failures.delete(oldest);
    }
    return skipMs;
  }

  function baseConfig(request: GenerateRequest): GenerateContentConfig {
    const config: GenerateContentConfig = {};
    if (request.output.format === 'json') {
      config.responseMimeType = 'application/json';
      config.responseSchema = toGenAiSchema(request.output.schema);
    }
    if (request.temperature !== undefined) config.temperature = request.temperature;
    if (request.maxOutputTokens !== undefined) config.maxOutputTokens = request.maxOutputTokens;
    // 通常経路とキャッシュ経路の両方がこの config を使う（キャッシュとの併用可否は未確認。冒頭の注記）。
    if (thinkingConfig) config.thinkingConfig = { ...thinkingConfig };
    return config;
  }

  /**
   * caches.create を 1 回呼び、結果を表に反映する（成功は cacheMap、失敗は failures）。reject しない。
   * 呼び出し側が待ちを打ち切った後も CACHE_CREATE_ABORT_MS までは続く。
   * 結果の記録と進行中の印の解除は、await を挟まずに続けて行う。待ちを打ち切った側は「進行中の印が
   * 残っているか」で作成が終わったかを判定するので、記録の後でログを待つ間に印が残っていると、
   * 記録した結果を短い失敗で上書きされてしまうため。
   */
  async function createCache(
    key: string,
    prefix: CacheablePrefix,
    systemInstruction: string | undefined,
    createdAt: number,
    ttlSeconds: number,
  ): Promise<PrefixCacheOutcome> {
    let created: { name?: string };
    try {
      created = await callWithTimeout(
        (signal) =>
          client.caches.create({
            model,
            config: {
              ...(systemInstruction !== undefined ? { systemInstruction } : {}),
              contents: userContents(prefix.text),
              displayName: key.slice(0, DISPLAY_NAME_MAX_LENGTH),
              ttl: `${ttlSeconds}s`,
              httpOptions: { timeout: CACHE_CREATE_ABORT_MS },
              abortSignal: signal,
            },
          }),
        CACHE_CREATE_ABORT_MS,
      );
    } catch (err) {
      // 最小トークン未満（400）や権限エラー（403）・混雑（429・5xx）・時間切れ等で失敗しうる。
      // 失敗時は通常入力にフォールバックして主機能を維持し、同じ鍵での作成をしばらく止める。
      const status = statusOf(err);
      inFlight.delete(key);
      const skipCreateMs = rememberFailure(key, status === PERMANENT_FAILURE_STATUS, ttlSeconds);
      await logger.warn({
        event: 'chat.cache_create_failed',
        cacheKey: prefix.key,
        error: err instanceof Error ? err.message : String(err),
        status: status ?? null,
        timedOut: isTimeoutLike(err),
        skipCreateMs,
      });
      return { status: 'failed', ref: null };
    }
    inFlight.delete(key);
    if (!created.name) {
      rememberFailure(key, false, ttlSeconds);
      await logger.warn({ event: 'chat.cache_create_no_name', cacheKey: prefix.key });
      return { status: 'failed', ref: null };
    }
    cacheMap.set(key, { name: created.name, createdAt, ttlSeconds });
    failures.delete(key);
    return { status: 'created', ref: created.name };
  }

  async function getOrCreateCache(
    prefix: CacheablePrefix,
    systemInstruction: string | undefined,
    waitMs: number,
    timing: GenerateRequest['timing'],
  ): Promise<PrefixCacheOutcome> {
    const key = buildPrefixCacheKey(prefix.key, systemInstruction, prefix.text, model);
    const createdAt = now();

    // 判定の順: 有効なキャッシュ → 進行中の作成 → 最近の失敗。
    const entry = cacheMap.get(key);
    if (entry && isAlive(entry, createdAt)) {
      return { status: 'hit', ref: entry.name };
    }
    // 同じ鍵の作成が進行中なら、待たずに通常入力で送る（理由は冒頭の注記）。待ちを打ち切った後に裏で
    // 続いている作成もここに入る（短い失敗も覚えているが、進行中であることを状態に出す）。
    if (inFlight.has(key)) {
      return { status: 'skipped_in_flight', ref: null };
    }
    // 最近失敗した鍵は作成を試さない（warn は失敗したときに 1 回だけ出ている）。
    const failure = failures.get(key);
    if (failure && createdAt < failure.retryAt) {
      return { status: 'skipped_recent_failure', ref: null };
    }

    // 作成の前に期限切れの項目を掃除する（この鍵の古い項目も含む。作成に失敗しても残さない）。
    sweepExpired(createdAt);

    const ttlSeconds = prefix.ttlSeconds ?? DEFAULT_PREFIX_CACHE_TTL_SECONDS;
    const attempt = createCache(key, prefix, systemInstruction, createdAt, ttlSeconds);
    inFlight.set(key, attempt);
    const outcome = await waitAtMost(attempt, waitMs);
    if (timing) timing.prefixCacheCreateMs = now() - createdAt;
    if (outcome !== WAIT_EXPIRED) return outcome;

    // 待ちの打ち切りと作成の確定が同じ時点で重なると、ここに来た時には作成が終わっていることがある。
    // そのときは何も書かず、終わった結果に従う（成功ならそのキャッシュを使い、失敗ならその失敗として扱う）。
    // 短い失敗を書くと、作成が記録した 400 の長い失敗や成功の登録を上書きしてしまい、成功していたのに
    // キャッシュを使わない取りこぼしにもなるため。作成は結果を記録した時点で進行中の印を外すので、
    // 印が今回の作成のままなら、まだ終わっていない。
    if (inFlight.get(key) !== attempt) return attempt;

    // まだ進行中: 短い失敗として覚えて通常入力で送る（作成は裏で続き、結果が出たら覚え直す）。
    rememberFailure(key, false, ttlSeconds);
    await logger.warn({ event: 'chat.cache_create_timeout', cacheKey: prefix.key, waitMs });
    return { status: 'failed', ref: null };
  }

  /**
   * generateContent を呼ぶ。timeoutMs があれば、その時間で中断して LlmProviderError（timeout）を投げる。
   * 0 以下なら呼ばずに時間切れにする（既に中断済みの signal を渡すと、SDK が中断されないため）。
   */
  async function sendGenerate(
    params: GenerateContentParameters,
    timeoutMs: number | undefined,
  ): Promise<GenAiResponseLike> {
    if (timeoutMs === undefined) return client.models.generateContent(params);
    try {
      return await callWithTimeout(
        (signal) =>
          client.models.generateContent({
            ...params,
            config: { ...params.config, httpOptions: { timeout: timeoutMs }, abortSignal: signal },
          }),
        timeoutMs,
      );
    } catch (err) {
      if (isTimeoutLike(err)) throw new LlmProviderError({ kind: 'timeout', cause: err });
      throw err;
    }
  }

  return {
    async generate(request: GenerateRequest): Promise<GenerateResult> {
      const startedAt = now();
      const config = baseConfig(request);
      let contents: Content[];
      let prefixCache: PrefixCacheOutcome | undefined;

      if (request.cacheablePrefix) {
        const waitMs =
          request.timeoutMs === undefined
            ? CACHE_CREATE_WAIT_MS
            : Math.min(CACHE_CREATE_WAIT_MS, request.timeoutMs);
        prefixCache = await getOrCreateCache(
          request.cacheablePrefix,
          request.systemInstruction,
          waitMs,
          request.timing,
        );
        if (prefixCache.ref) {
          // キャッシュ経路: systemInstruction と前置部分はキャッシュ側にあるので、prompt だけ送る。
          config.cachedContent = prefixCache.ref;
          contents = userContents(request.prompt);
        } else {
          // フォールバック: 前置部分と prompt を空行 1 つでつないで 1 つの入力にする。
          if (request.systemInstruction !== undefined) {
            config.systemInstruction = request.systemInstruction;
          }
          contents = userContents(`${request.cacheablePrefix.text}\n\n${request.prompt}`);
        }
      } else {
        if (request.systemInstruction !== undefined) {
          config.systemInstruction = request.systemInstruction;
        }
        contents = userContents(request.prompt);
      }

      // 作成の待ちに使った分を引いた残りを generateContent に渡す（generate 全体で timeoutMs に収める）。
      const remainingMs =
        request.timeoutMs === undefined ? undefined : request.timeoutMs - (now() - startedAt);
      const response = await sendGenerate({ model, contents, config }, remainingMs);

      const result: GenerateResult = {
        text: response.text ?? '',
        finishReason: toFinishReason(response.candidates?.[0]?.finishReason),
        usage: toTokenUsage(response.usageMetadata),
      };
      if (prefixCache) result.prefixCache = prefixCache;
      return result;
    },
  };
}

/**
 * 本番用: Vertex AI 経由の GoogleGenAI クライアントでアダプタを作る（env は呼び出し側が読む）。
 * `effort` を渡すと `toGeminiThinking` で thinking に写す（表に無いモデルはここで throw）。
 * `effort` の省略時は thinkingConfig を送らない（モデルの既定。呼び出し側が effort を渡すまでの互換）。
 */
export function createDefaultGeminiLlmProvider(params: {
  project: string;
  location: string;
  model: string;
  effort?: LlmEffort;
}): LlmProvider {
  const thinking = params.effort !== undefined ? toGeminiThinking(params.effort, params.model) : undefined;
  return createGeminiLlmProvider({
    client: new GoogleGenAI({
      vertexai: true,
      project: params.project,
      location: params.location,
    }),
    model: params.model,
    ...(thinking ? { thinking } : {}),
  });
}
