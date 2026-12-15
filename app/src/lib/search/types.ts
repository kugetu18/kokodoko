/**
 * ナレッジ検索の境界（interface）。
 *
 * 呼び出し側は `@/lib/search` の `getKnowledgeSearch()` で実装を受け取り、必要な側の型
 * （来館者チャットは KnowledgeSearcher、管理画面は KnowledgeIndexer）だけを使う。
 * 実装固有の参照形式や接続先の情報は、この interface には出さない。
 */

/**
 * 取り込み元。本文は BlobStore のこのキーに置く（例: knowledge/{areaId}/{docId}.txt）。
 * 実装はこのキーを自分の参照形式に変換してよいが、呼び出し側にはキーだけを見せる。
 */
export interface KnowledgeSource {
  key: string;
}

export interface KnowledgeEntry {
  docId: string;
  /** エリア ID。全エリア横断は GLOBAL_AREA_ID（@/lib/areaKnowledge）。 */
  areaId: string;
  source: KnowledgeSource;
}

export interface KnowledgeQuery {
  text: string;
  /**
   * 指定すると、このエリアのものと GLOBAL_AREA_ID のものだけを返す。
   * 省略すると全件が対象（管理画面の確認用チャット）。
   */
  areaId?: string;
  /** 上位何件まで返すか。 */
  limit: number;
}

export interface KnowledgeHit {
  docId: string;
  /** 実装が定める 0〜1 の関連度（hybrid は埋め込みの cosine を 0〜1 に丸めた値）。取得できない実装や取得に失敗したときは undefined。 */
  score?: number;
}

/** 検索（来館者チャット）。 */
export interface KnowledgeSearcher {
  search(query: KnowledgeQuery): Promise<KnowledgeHit[]>;
}

/**
 * upsert の結果。
 *   - indexed: 索引に反映済み。すぐ検索できる。
 *   - accepted: 取り込みを受け付けた。反映は非同期（findIndexed で確認する）。
 * embedding は埋め込みを扱う実装だけが返す（created: 新規作成 / reused: 内容ハッシュ一致で再利用 / none: 埋め込みなし）。
 */
export interface UpsertResult {
  status: 'indexed' | 'accepted';
  embedding?: 'created' | 'reused' | 'none';
}

/** 索引の登録と削除（管理画面）。 */
export interface KnowledgeIndexer {
  /**
   * 索引に取り込む。同じ docId があれば置き換える。
   * 戻り値の status が 'indexed' なら反映済み（すぐ検索できる）、'accepted' なら受け付けただけで、
   * 反映は非同期（数分かかることがある。findIndexed で確認する）。
   */
  upsert(entry: KnowledgeEntry): Promise<UpsertResult>;
  /** source に結びつく索引をすべて消す。消した件数を返す。無ければ 0（成功）。 */
  removeBySource(source: KnowledgeSource): Promise<number>;
  /** 渡した source のうち、取り込みが完了したものの key の集合。 */
  findIndexed(sources: readonly KnowledgeSource[]): Promise<Set<string>>;
}

/** ハイブリッド検索の索引レコード。本文の真の値は BlobStore にあり、text はその複製。 */
export interface KnowledgeIndexRecord {
  docId: string;
  /** エリア ID。全エリア横断は GLOBAL_AREA_ID。 */
  areaId: string;
  /** 本文の BlobStore キー（KnowledgeSource.key と同じ値）。 */
  sourceKey: string;
  /** 索引用の本文（title と content を結合した文字列）。 */
  text: string;
  /** text の内容ハッシュ。一致すれば埋め込みを再利用できる。 */
  contentHash: string;
  /** 埋め込み。無い場合（EMBEDDING_PROVIDER=none や作成失敗）は undefined。 */
  embedding?: { model: string; dims: number; vector: number[] };
  updatedAt: number;
}

/** 索引レコードの保存先。検索層はこの interface だけに依存し、Repository の実装には依存しない。 */
export interface KnowledgeIndexStore {
  listByAreas(areaIds: readonly string[]): Promise<KnowledgeIndexRecord[]>;
  listAll(): Promise<KnowledgeIndexRecord[]>;
  findBySourceKeys(keys: readonly string[]): Promise<KnowledgeIndexRecord[]>;
  get(docId: string): Promise<KnowledgeIndexRecord | null>;
  save(record: KnowledgeIndexRecord): Promise<void>;
  delete(docId: string): Promise<void>;
  /** スコープ（areaId。_global を含む）ごとの改訂番号。未登録のスコープは 0。 */
  getRevisions(scopes: readonly string[]): Promise<Record<string, number>>;
  /** スコープの改訂番号を +1 する。 */
  bumpRevision(scope: string): Promise<void>;
}

export interface KnowledgeSearch extends KnowledgeSearcher, KnowledgeIndexer {}

/** 検索側の失敗。message は利用者に返してよい文言で、詳細は cause に入れる。 */
export class KnowledgeSearchError extends Error {
  /**
   * 失敗の詳細（応答本文など）。サーバーのログにだけ出し、利用者には返さない。
   * tsconfig の lib が ES2020 で Error の options 引数（ES2022）を型として使えないため、自前で持つ。
   */
  readonly cause?: unknown;

  constructor(
    readonly operation: 'search' | 'upsert' | 'remove' | 'findIndexed',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'KnowledgeSearchError';
    if (options && 'cause' in options) this.cause = options.cause;
  }
}
