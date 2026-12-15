/**
 * ハイブリッド検索（BM25 ＋ 埋め込みの cosine → RRF）による KnowledgeSearch 実装。
 *
 * 依存は注入だけ（索引レコードの保存先 KnowledgeIndexStore、EmbeddingClient | null、BlobStore）。環境変数は読まない。
 *
 * 契約:
 *   - search: areaId を指定したら、そのエリアと GLOBAL_AREA_ID のものだけ。省略で全件。
 *     質問を BM25（MiniSearch。text.ts の分割）で上位 BM25_TOP_K 件、埋め込みの cosine で上位 VECTOR_TOP_K 件取り、
 *     RRF（k=60）で順位を決めて上位 limit 件を返す。score はその文書の cosine を 0〜1 に丸めた値。
 *     ベクトルが無い文書・embedding が null・質問の埋め込みに失敗したときは score を undefined にする（BM25 だけ）。
 *     KNOWLEDGE_MIN_SCORE による足切りは呼び出し側（chat）が行う。
 *   - upsert: 本文を BlobStore から読み、内容ハッシュ・モデル・次元が一致すれば埋め込みを再利用し、索引に保存して
 *     スコープと ALL_SCOPE の revision を +1 する。戻り値は { status: 'indexed', embedding }。
 *     embedding が null（none）でも、内容ハッシュが一致すれば保存済みのベクトルは引き継いで保存する。
 *     埋め込みの作成に失敗したら、ベクトルなしで保存してから KnowledgeSearchError を投げる（BM25 では検索できる）。
 *   - removeBySource: source.key に結びつくレコードを消し、件数を返す。
 *   - findIndexed: 渡した key のうち索引レコードがあるもの。
 *
 * キャッシュ: areaId 指定の検索は、スコープ（[areaId, '_global']）ごとに索引をプロセス内に持つ（キャッシュのキーは
 * `area:${areaId}`）。areaId を省略した検索（全件）は予約スコープ ALL_SCOPE（'_all'）の revision で照合して同じく持つ
 * （キャッシュのキーは 'all'。upsert・削除のたびに対象のスコープと '_all' の両方を +1 する）。検索のたびに revision を
 * 読み、同じで TTL 以内なら再利用する。
 * 同時の作り直しは Promise を共有して 1 回にまとめる。キャッシュは件数の上限（MAX_CACHED_SCOPES）つきの LRU で、
 * 超えたら最も長く使われていないものを捨てる（/api/chat は任意の areaId を送れるため、上限が無いとメモリが膨らむ）。
 */
import MiniSearch from 'minisearch';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { getText } from '@/lib/blob';
import type { BlobStore } from '@/lib/blob/types';
import { EmbeddingError } from '@/lib/embedding/types';
import type { EmbeddingClient, EmbeddingPurpose } from '@/lib/embedding/types';
import { logger as defaultLogger } from '@/lib/logger';
import { NEUTRAL_MESSAGES } from './messages';
import { reciprocalRankFusion } from './rrf';
import type { FusedItem, RankedItem } from './rrf';
import { KnowledgeSearchError } from './types';
import type { KnowledgeHit, KnowledgeIndexRecord, KnowledgeIndexStore, KnowledgeSearch } from './types';
import { clamp01, dot, l2Normalize } from './vector';
import { contentHash, normalize, tokenize } from './text';

/** BM25 で取る上位件数。 */
export const BM25_TOP_K = 20;
/** cosine で取る上位件数。 */
export const VECTOR_TOP_K = 20;
/** RRF の k。 */
export const RRF_K = 60;
/** スコープのキャッシュの寿命（revision の加算に失敗したときの保険）。 */
export const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * プロセス内に持つスコープのキャッシュの件数の上限（LRU）。options.maxCachedScopes で上書きできる。
 * エリアの 1 エントリは _global の文書（ベクトル込み）を複製して持つので、大きさは _global の件数に比例する。
 */
export const MAX_CACHED_SCOPES = 20;
/**
 * areaId を省略した検索（全件）の予約スコープ。revision のメタ（bumpRevision('_all')）に使う。
 * GLOBAL_AREA_ID（'_global'）とは別の値で、実エリアの ID（generateId の `spot_xxx` 形式など）は '_' で始まらない。
 * キャッシュのキーはエリア（`area:${areaId}`）と全件（ALL_CACHE_KEY）で名前空間を分けているので、利用者が areaId に
 * '_all' を送っても全件のキャッシュとは別のエントリになり、互いに追い出し合わない。
 */
export const ALL_SCOPE = '_all';
/** 全件の検索のキャッシュのキー（エリアのキー `area:${areaId}` とは衝突しない）。 */
const ALL_CACHE_KEY = 'all';
/** 文書の埋め込みに渡す先頭の文字数。 */
export const DOCUMENT_EMBED_MAX_CHARS = 2000;
/** title（先頭行）の重み。 */
const TITLE_BOOST = 2;
/** knowledge_search.hybrid のログに出す上位件数と、質問の先頭の文字数。 */
const LOG_TOP_N = 5;
const LOG_QUERY_CHARS = 100;
/** knowledge_search.embedding_failed のログに出す cause の先頭の文字数。 */
const LOG_CAUSE_CHARS = 300;

export const EMBEDDING_FAILED_MESSAGE = '埋め込みの作成に失敗しました。キーワード検索だけで使われます';

export interface HybridSearchLogger {
  info(payload: { event: string; [key: string]: unknown }): Promise<void> | void;
  warn(payload: { event: string; [key: string]: unknown }): Promise<void> | void;
}

export interface HybridKnowledgeSearchOptions {
  store: KnowledgeIndexStore;
  /** null は埋め込みを使わない設定（BM25 だけで動く）。 */
  embedding: EmbeddingClient | null;
  /** 本文の読み取りに使う。関数で受け取り、テストでの差し替えを効かせる。 */
  getBlobStore: () => BlobStore;
  /** 時刻（ミリ秒）。TTL と所要時間に使う。既定 Date.now。 */
  now?: () => number;
  /** 既定 DEFAULT_CACHE_TTL_MS。 */
  cacheTtlMs?: number;
  /** キャッシュするスコープの件数の上限（正の整数）。既定 MAX_CACHED_SCOPES。 */
  maxCachedScopes?: number;
  /** 既定 @/lib/logger。 */
  logger?: HybridSearchLogger;
}

interface MiniSearchDoc {
  id: string;
  title: string;
  body: string;
}

/** 構築済みの索引（スコープ 1 つ分、または全件）。 */
interface LoadedIndex {
  miniSearch: MiniSearch<MiniSearchDoc>;
  /** 正規化済みのベクトル。無い・モデル不一致の文書と、embedding が null のときは入れない。 */
  vectors: Map<string, Float32Array>;
  /** 質問のベクトルと次元が合わない件数を warn したか（索引 1 つにつき 1 回だけ出す）。 */
  queryDimsWarned: boolean;
}

interface ScopeCache {
  /** 照合用のキー（revisionsKey。スコープ名を含む）。 */
  revisionsKey: string;
  loadedAt: number;
  index: LoadedIndex;
}

interface Building {
  revisionsKey: string;
  promise: Promise<ScopeCache>;
}

type CacheState = 'hit' | 'rebuilt';

function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 例外の cause の message（先頭 LOG_CAUSE_CHARS 文字）。無ければ undefined。 */
function describeCause(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null || !('cause' in e)) return undefined;
  const cause = (e as { cause?: unknown }).cause;
  const text = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return text ? text.slice(0, LOG_CAUSE_CHARS) : undefined;
}

/** エリアの検索のキャッシュのキー。 */
function areaCacheKey(areaId: string): string {
  return `area:${areaId}`;
}

function scopesOf(areaId: string): string[] {
  return areaId === GLOBAL_AREA_ID ? [GLOBAL_AREA_ID] : [areaId, GLOBAL_AREA_ID];
}

function revisionsKey(scopes: readonly string[], revisions: Record<string, number>): string {
  return scopes.map((s) => `${s}:${revisions[s] ?? 0}`).join('|');
}

/** 本文（`${title}\n\n${content}\n`）を先頭行と残りに分ける。 */
function splitTitle(text: string): { title: string; body: string } {
  const i = text.indexOf('\n');
  return i < 0 ? { title: text, body: '' } : { title: text.slice(0, i), body: text.slice(i + 1) };
}

function newMiniSearch(): MiniSearch<MiniSearchDoc> {
  return new MiniSearch<MiniSearchDoc>({
    idField: 'id',
    fields: ['title', 'body'],
    storeFields: [],
    tokenize: (text) => tokenize(text),
    // tokenize で正規化済み。既定の小文字化をもう一度かけない。
    processTerm: (term) => term,
    searchOptions: {
      boost: { title: TITLE_BOOST },
      combineWith: 'OR',
      prefix: false,
      fuzzy: false,
    },
  });
}

/** レコードの埋め込みがクライアントと同じモデル・次元か。dimensions 未指定なら次元はベクトルの長さで見る。 */
function embeddingMatches(
  embedding: NonNullable<KnowledgeIndexRecord['embedding']>,
  client: EmbeddingClient,
): boolean {
  if (embedding.model !== client.model) return false;
  if (embedding.vector.length !== embedding.dims) return false;
  if (client.dimensions !== undefined && embedding.dims !== client.dimensions) return false;
  return true;
}

export function createHybridKnowledgeSearch(options: HybridKnowledgeSearchOptions): KnowledgeSearch {
  const { store, embedding: client, getBlobStore } = options;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxCachedScopes = options.maxCachedScopes ?? MAX_CACHED_SCOPES;
  if (!Number.isSafeInteger(maxCachedScopes) || maxCachedScopes <= 0) {
    throw new Error('createHybridKnowledgeSearch: maxCachedScopes は正の整数で指定してください');
  }
  const log: HybridSearchLogger = options.logger ?? defaultLogger;

  /**
   * キーは `area:${areaId}`（スコープは scopesOf(areaId)）。全件は ALL_CACHE_KEY。
   * Map の挿入順を LRU の順に使う（先頭が最も古い。使うたびに末尾へ移す）。
   */
  const caches = new Map<string, ScopeCache>();
  /**
   * 作り直し中のもの（同時の作り直しを 1 回にまとめる）。終われば消す。上限を超えたら古いものから外すが、これは
   * Map の大きさだけを抑える: 外された構築もそのまま続くので、構築中のメモリや同時に走る構築の数は抑えない
   * （それは要求の同時実行数で決まる）。外された areaId に同時の要求が来ると、構築は二重になる。
   */
  const building = new Map<string, Building>();
  /** 無効化のたびに +1。作り直しの途中で無効化されたら、その結果はキャッシュに入れない。 */
  let generation = 0;

  /** map の末尾（最近使用）に置き、上限を超えたら先頭（最も古い）から捨てる。 */
  function putLru<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > maxCachedScopes) {
      const oldest = map.keys().next();
      if (oldest.done) break;
      map.delete(oldest.value);
    }
  }

  async function warnEmbeddingFailed(e: unknown, purpose: EmbeddingPurpose, docId?: string): Promise<void> {
    const status = e instanceof EmbeddingError ? e.status : undefined;
    const cause = describeCause(e);
    await log.warn({
      event: 'knowledge_search.embedding_failed',
      kind: e instanceof EmbeddingError ? e.kind : 'unknown',
      ...(status !== undefined ? { status } : {}),
      provider: client?.provider,
      model: client?.model,
      purpose,
      ...(docId !== undefined ? { docId } : {}),
      error: describeError(e),
      ...(cause !== undefined ? { cause } : {}),
    });
  }

  async function buildIndex(
    records: readonly KnowledgeIndexRecord[],
    scope: string,
    revisions: Record<string, number>,
    startedAt: number,
  ): Promise<LoadedIndex> {
    const miniSearch = newMiniSearch();
    const vectors = new Map<string, Float32Array>();
    let totalChars = 0;
    let vectorMissing = 0;
    let vectorMismatch = 0;
    const seen = new Set<string>();
    const docs: MiniSearchDoc[] = [];
    for (const r of records) {
      if (seen.has(r.docId)) continue;
      seen.add(r.docId);
      totalChars += r.text.length;
      docs.push({ id: r.docId, ...splitTitle(r.text) });
      if (!r.embedding) {
        vectorMissing++;
        continue;
      }
      // 埋め込みを使わない設定（client が null）では、保存済みのベクトルは読まない。
      if (!client) continue;
      if (!embeddingMatches(r.embedding, client)) {
        vectorMismatch++;
        continue;
      }
      const v = l2Normalize(r.embedding.vector);
      if (v) vectors.set(r.docId, v);
      else vectorMissing++;
    }
    miniSearch.addAll(docs);

    if (vectorMismatch > 0 && client) {
      await log.warn({
        event: 'knowledge_search.vector_mismatch',
        scope,
        count: vectorMismatch,
        model: client.model,
        dimensions: client.dimensions ?? null,
      });
    }
    await log.info({
      event: 'knowledge_search.index_loaded',
      scope,
      revisions,
      docCount: docs.length,
      totalChars,
      vectorMissing,
      vectorMismatch,
      loadMs: now() - startedAt,
    });
    return { miniSearch, vectors, queryDimsWarned: false };
  }

  /**
   * キャッシュの照合と作り直し。cacheKey はキャッシュのキー、revisionScopes は照合に使う revision のスコープ、
   * list は作り直しのときの読み取り、label はログの scope。
   */
  async function loadCached(
    cacheKey: string,
    revisionScopes: readonly string[],
    list: () => Promise<KnowledgeIndexRecord[]>,
    label: string,
  ): Promise<{ index: LoadedIndex; cache: CacheState }> {
    const revisions = await store.getRevisions(revisionScopes);
    const key = revisionsKey(revisionScopes, revisions);
    const cached = caches.get(cacheKey);
    if (cached && cached.revisionsKey === key && now() - cached.loadedAt < ttlMs) {
      putLru(caches, cacheKey, cached);
      return { index: cached.index, cache: 'hit' };
    }
    const inflight = building.get(cacheKey);
    if (inflight && inflight.revisionsKey === key) {
      return { index: (await inflight.promise).index, cache: 'rebuilt' };
    }

    const startedGeneration = generation;
    const promise = (async (): Promise<ScopeCache> => {
      const startedAt = now();
      const records = await list();
      const index = await buildIndex(records, label, revisions, startedAt);
      return { revisionsKey: key, loadedAt: now(), index };
    })();
    const entry: Building = { revisionsKey: key, promise };
    putLru(building, cacheKey, entry);
    try {
      const built = await promise;
      if (generation === startedGeneration) putLru(caches, cacheKey, built);
      return { index: built.index, cache: 'rebuilt' };
    } finally {
      if (building.get(cacheKey) === entry) building.delete(cacheKey);
    }
  }

  function loadScope(areaId: string): Promise<{ index: LoadedIndex; cache: CacheState }> {
    const scopes = scopesOf(areaId);
    return loadCached(areaCacheKey(areaId), scopes, () => store.listByAreas(scopes), scopes.join('+'));
  }

  function loadAll(): Promise<{ index: LoadedIndex; cache: CacheState }> {
    return loadCached(ALL_CACHE_KEY, [ALL_SCOPE], () => store.listAll(), 'all');
  }

  /**
   * 1 回の書き込み（upsert・removeBySource）で触れたスコープの集合と ALL_SCOPE の revision を、重複なしで 1 回ずつ
   * +1 し（1 回の Promise.all）、自分のキャッシュを捨てる（_global を含むなら全スコープ）。
   * 加算の失敗はスコープごとに warn で続行。scopes が空なら何もしない。
   */
  async function bumpScopes(scopes: Iterable<string>): Promise<void> {
    const areas = new Set(scopes);
    if (areas.size === 0) return;
    await Promise.all(
      [...new Set([...areas, ALL_SCOPE])].map(async (s) => {
        try {
          await store.bumpRevision(s);
        } catch (e) {
          await log.warn({ event: 'knowledge_search.revision_bump_failed', scope: s, error: describeError(e) });
        }
      }),
    );
    generation++;
    if (areas.has(GLOBAL_AREA_ID)) {
      caches.clear();
      building.clear();
    } else {
      for (const key of [...[...areas].map(areaCacheKey), ALL_CACHE_KEY]) {
        caches.delete(key);
        building.delete(key);
      }
    }
  }

  /** 質問の埋め込み。失敗しても throw せず null を返す（BM25 だけに落とす）。 */
  async function embedQuery(text: string): Promise<{ vector: Float32Array | null; embedMs: number | null }> {
    if (!client) return { vector: null, embedMs: null };
    const startedAt = now();
    try {
      const [raw] = await client.embed([text], 'query');
      if (!raw || raw.length === 0) throw new Error('埋め込みの応答が空です');
      return { vector: l2Normalize(raw), embedMs: now() - startedAt };
    } catch (e) {
      await warnEmbeddingFailed(e, 'query');
      return { vector: null, embedMs: now() - startedAt };
    }
  }

  async function wrapStore<T>(
    operation: KnowledgeSearchError['operation'],
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof KnowledgeSearchError) throw e;
      await log.warn({ event: 'knowledge_search.store_failed', operation, error: describeError(e) });
      throw new KnowledgeSearchError(operation, NEUTRAL_MESSAGES[operation], { cause: e });
    }
  }

  return {
    async search(query) {
      const startedAt = now();
      const limit = Math.max(0, Math.floor(query.limit));
      if (limit === 0) return [];

      // 索引の読み込みと質問の埋め込みを並走させる（embedQuery は reject しない）。
      const embedded = embedQuery(query.text);
      const loaded = await wrapStore('search', () =>
        query.areaId ? loadScope(query.areaId) : loadAll(),
      ).catch(async (e: unknown) => {
        await embedded;
        throw e;
      });
      const { index, cache } = loaded;
      const { vector: queryVector, embedMs } = await embedded;

      // BM25
      const bm25List: RankedItem[] = index.miniSearch
        .search(query.text)
        .slice(0, BM25_TOP_K)
        .map((r) => ({ docId: String(r.id) }));

      // cosine（全件総当たり）
      const cosines = new Map<string, number>();
      let dimsMismatch = 0;
      if (queryVector) {
        for (const [docId, v] of index.vectors) {
          if (v.length !== queryVector.length) {
            dimsMismatch++;
            continue;
          }
          cosines.set(docId, dot(queryVector, v));
        }
      }
      if (dimsMismatch > 0 && !index.queryDimsWarned) {
        index.queryDimsWarned = true;
        await log.warn({
          event: 'knowledge_search.vector_mismatch',
          scope: query.areaId ? scopesOf(query.areaId).join('+') : 'all',
          count: dimsMismatch,
          model: client?.model,
          queryDims: queryVector?.length,
        });
      }
      const vecList: RankedItem[] = [...cosines]
        .sort(([da, a], [db, b]) => (a !== b ? b - a : da < db ? -1 : da > db ? 1 : 0))
        .slice(0, VECTOR_TOP_K)
        .map(([docId, score]) => ({ docId, score }));

      for (const item of bm25List) {
        const c = cosines.get(item.docId);
        if (c !== undefined) item.score = c;
      }
      const fused: FusedItem[] = reciprocalRankFusion([bm25List, vecList], RRF_K);
      const hits: KnowledgeHit[] = fused.slice(0, limit).map((f) => {
        const c = cosines.get(f.docId);
        return c === undefined ? { docId: f.docId } : { docId: f.docId, score: clamp01(c) };
      });

      await log.info({
        event: 'knowledge_search.hybrid',
        areaId: query.areaId ?? null,
        mode: cosines.size > 0 ? 'hybrid' : 'bm25_only',
        cache,
        top: fused.slice(0, LOG_TOP_N).map((f) => ({
          docId: f.docId,
          bm25Rank: f.ranks[0] ?? null,
          vecRank: f.ranks[1] ?? null,
          cosine: cosines.get(f.docId) ?? null,
          rrf: f.rrf,
        })),
        hitCount: hits.length,
        embedMs,
        totalMs: now() - startedAt,
        query: query.text.slice(0, LOG_QUERY_CHARS),
      });
      return hits;
    },

    async upsert(entry) {
      const key = entry.source.key;
      const raw = await wrapStore('upsert', () => getText(getBlobStore(), key));
      if (raw === null) {
        await log.warn({ event: 'knowledge_search.source_missing', docId: entry.docId, key });
        throw new KnowledgeSearchError('upsert', NEUTRAL_MESSAGES.upsert, {
          cause: new Error(`本文がありません: ${key}`),
        });
      }
      const normalized = normalize(raw);
      const hash = contentHash(normalized);
      const existing = await wrapStore('upsert', () => store.get(entry.docId));

      let embedding: KnowledgeIndexRecord['embedding'];
      let embeddingStatus: 'created' | 'reused' | 'none' = 'none';
      let embedFailure: unknown;
      let embedFailed = false;
      if (client) {
        if (
          existing?.embedding &&
          existing.contentHash === hash &&
          embeddingMatches(existing.embedding, client)
        ) {
          embedding = existing.embedding;
          embeddingStatus = 'reused';
        } else {
          try {
            const [vector] = await client.embed([normalized.slice(0, DOCUMENT_EMBED_MAX_CHARS)], 'document');
            if (!vector || vector.length === 0) throw new Error('埋め込みの応答が空です');
            embedding = { model: client.model, dims: vector.length, vector: [...vector] };
            embeddingStatus = 'created';
          } catch (e) {
            await warnEmbeddingFailed(e, 'document', entry.docId);
            embedFailure = e;
            embedFailed = true;
          }
        }
      } else if (existing?.embedding && existing.contentHash === hash) {
        // 埋め込みを使わない設定（none）でも、内容が同じなら保存済みのベクトルを引き継ぐ（embeddingStatus は none のまま）。
        // none では使われないが、gemini に戻したときに作り直さずに済む。
        embedding = existing.embedding;
      }

      const record: KnowledgeIndexRecord = {
        docId: entry.docId,
        areaId: entry.areaId,
        sourceKey: key,
        text: raw,
        contentHash: hash,
        ...(embedding ? { embedding } : {}),
        updatedAt: now(),
      };
      await wrapStore('upsert', () => store.save(record));
      // エリアの移動なら新・旧の両方（と ALL_SCOPE）を 1 回でまとめて上げる。
      await bumpScopes(existing ? [entry.areaId, existing.areaId] : [entry.areaId]);

      if (embedFailed) {
        throw new KnowledgeSearchError('upsert', EMBEDDING_FAILED_MESSAGE, { cause: embedFailure });
      }
      return { status: 'indexed', embedding: embeddingStatus };
    },

    async removeBySource(source) {
      const records = await wrapStore('remove', () => store.findBySourceKeys([source.key]));
      const scopes = new Set<string>();
      let count = 0;
      try {
        for (const r of records) {
          await wrapStore('remove', () => store.delete(r.docId));
          scopes.add(r.areaId);
          count++;
        }
      } finally {
        await bumpScopes(scopes);
      }
      return count;
    },

    async findIndexed(sources) {
      if (sources.length === 0) return new Set<string>();
      const wanted = new Set(sources.map((s) => s.key));
      const records = await wrapStore('findIndexed', () => store.findBySourceKeys([...wanted]));
      const found = new Set<string>();
      for (const r of records) {
        if (wanted.has(r.sourceKey)) found.add(r.sourceKey);
      }
      return found;
    },
  };
}
