/**
 * Vertex AI Search（Discovery Engine の REST API）による KnowledgeSearch 実装。
 *
 * Vertex 固有の事情はここに閉じ込める:
 *   - BlobStore のキー ⇔ `gs://{bucketName}/{key}` の変換
 *   - metadata JSONL（structData.areaId 付き）の生成と BlobStore への保存・削除
 *   - フィルタ構文（vertexFilter.ts の buildAreaFilter）
 *   - search / documents:import / documents 一覧 / DELETE の REST 呼び出し
 *
 * 環境変数は読まない（index.ts が生成時に渡す）。認証ライブラリを使うのは本番用ファクトリ
 * （createDefaultVertexKnowledgeSearch）だけで、注入版の createVertexKnowledgeSearch はトークン取得関数を受け取る。
 * 失敗は KnowledgeSearchError（中立な文言）に包み、応答本文などの詳細は cause とサーバーログ（warn）にだけ出す。
 */
import { GoogleAuth } from 'google-auth-library';
import type { BlobStore } from '@/lib/blob/types';
import { metadataPathOf } from '@/lib/knowledge/paths';
import { logger } from '@/lib/logger';
import { KnowledgeSearchError } from './types';
import type {
  KnowledgeEntry,
  KnowledgeHit,
  KnowledgeQuery,
  KnowledgeSearch,
  KnowledgeSource,
  UpsertResult,
} from './types';
import { NEUTRAL_MESSAGES } from './messages';
import { buildAreaFilter } from './vertexFilter';

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const API_BASE = 'https://discoveryengine.googleapis.com/v1';
/** 一覧はページングせず、1 回の取得で最大 1000 件を読む（小規模なら全件が 1 ページに収まる）。 */
const LIST_PAGE_SIZE = 1000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface VertexKnowledgeSearchOptions {
  projectId: string;
  location: string;
  dataStoreId: string;
  /** 本文と metadata を置くバケット。キー ⇔ gs:// の変換にだけ使う。 */
  bucketName: string;
  /** metadata JSONL の保存・削除に使う。関数で受け取り、テストでの差し替えを効かせる。 */
  getBlobStore: () => BlobStore;
  /** cloud-platform スコープのアクセストークンを返す。 */
  getAccessToken: () => Promise<string>;
  fetch: FetchLike;
}

type Operation = KnowledgeSearchError['operation'];

interface SearchResponse {
  results?: Array<{
    document?: { id?: string };
    modelScores?: { relevance_score?: { values?: number[] } };
  }>;
}

interface ImportResponse {
  name?: string;
  error?: { code?: number; message?: string };
}

interface IndexedDocument {
  /** リソース名（projects/…/documents/{id}）。DELETE の URL に使う。 */
  name: string;
  id?: string;
  content?: { uri?: string };
  /** 取り込み完了時刻（あれば完了）。 */
  indexTime?: string;
  indexStatus?: { indexTime?: string };
}

interface ListDocumentsResponse {
  documents?: IndexedDocument[];
}

function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createVertexKnowledgeSearch(options: VertexKnowledgeSearchOptions): KnowledgeSearch {
  const { projectId, location, dataStoreId, bucketName, getBlobStore, getAccessToken } = options;
  const doFetch = options.fetch;

  const dataStorePath = [
    'projects', projectId,
    'locations', location,
    'collections', 'default_collection',
    'dataStores', dataStoreId,
  ].join('/');
  const branchUrl = `${API_BASE}/${dataStorePath}/branches/0`;
  const searchUrl = `${API_BASE}/${dataStorePath}/servingConfigs/default_search:search`;

  const toGcsUri = (key: string) => `gs://${bucketName}/${key}`;

  function headers(token: string, withJsonBody: boolean): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      'X-Goog-User-Project': projectId,
      ...(withJsonBody ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  /** HTTP エラーなら応答本文を含む Error を投げる（この Error は cause にだけ入る）。 */
  async function ensureOk(res: Response, label: string): Promise<void> {
    if (res.ok) return;
    let body = '';
    try {
      body = await res.text();
    } catch {
      // 本文が読めなくてもステータスだけで報告する
    }
    throw new Error(`Discovery Engine ${label} 失敗 (HTTP ${res.status}): ${body}`);
  }

  /** 失敗を KnowledgeSearchError に包み、詳細を warn に出す。 */
  async function run<T>(operation: Operation, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof KnowledgeSearchError) throw e;
      await logger.warn({
        event: 'knowledge_search.failed',
        operation,
        error: describeError(e),
      });
      throw new KnowledgeSearchError(operation, NEUTRAL_MESSAGES[operation], { cause: e });
    }
  }

  async function listDocuments(token: string): Promise<IndexedDocument[]> {
    const res = await doFetch(`${branchUrl}/documents?pageSize=${LIST_PAGE_SIZE}`, {
      headers: headers(token, false),
    });
    await ensureOk(res, 'documents:list');
    const data = (await res.json()) as ListDocumentsResponse;
    return data.documents ?? [];
  }

  return {
    search(query: KnowledgeQuery): Promise<KnowledgeHit[]> {
      return run('search', async () => {
        const token = await getAccessToken();
        const body: Record<string, unknown> = {
          query: query.text,
          pageSize: query.limit,
          relevanceScoreSpec: { returnRelevanceScore: true },
        };
        const filter = buildAreaFilter(query.areaId);
        if (filter) body.filter = filter;

        const res = await doFetch(searchUrl, {
          method: 'POST',
          headers: headers(token, true),
          body: JSON.stringify(body),
        });
        await ensureOk(res, 'search');

        const data = (await res.json()) as SearchResponse;
        const hits: KnowledgeHit[] = [];
        for (const r of data.results ?? []) {
          const docId = r.document?.id ?? '';
          if (!docId) continue;
          // relevanceScoreSpec.returnRelevanceScore=true のときだけ返る（0.0〜1.0、0.1 刻み）
          const score = r.modelScores?.relevance_score?.values?.[0];
          hits.push({ docId, ...(typeof score === 'number' ? { score } : {}) });
        }
        return hits;
      });
    },

    upsert(entry: KnowledgeEntry): Promise<UpsertResult> {
      return run('upsert', async () => {
        // `/^knowledge\/.+\.txt$/` に当たらないキーは拒否する。規則の外のキーから metadata のキーを導くと、
        // 本文そのものや配信対象（areas/ など）のキーに書きうるため。
        const metadataKey = metadataPathOf(entry.source.key);
        if (metadataKey === null) {
          throw new Error(`本文のキーから metadata のキーを導けません: ${entry.source.key}`);
        }

        // 1 ドキュメント 1 行。dataSchema='document' で structData（areaId のフィルタ用）を載せる。
        const record = {
          id: entry.docId,
          structData: { areaId: entry.areaId },
          content: { mimeType: 'text/plain', uri: toGcsUri(entry.source.key) },
        };
        await getBlobStore().put(metadataKey, `${JSON.stringify(record)}\n`, {
          contentType: 'application/jsonl',
        });

        const token = await getAccessToken();
        const res = await doFetch(`${branchUrl}/documents:import`, {
          method: 'POST',
          headers: headers(token, true),
          body: JSON.stringify({
            gcsSource: { inputUris: [toGcsUri(metadataKey)], dataSchema: 'document' },
            reconciliationMode: 'INCREMENTAL',
          }),
        });
        await ensureOk(res, 'import');
        // long-running operation の完了は待たない
        const data = (await res.json()) as ImportResponse;
        if (data.error) {
          throw new Error(`Discovery Engine import エラー: ${data.error.message ?? 'unknown'}`);
        }
        return { status: 'accepted' };
      });
    },

    async removeBySource(source: KnowledgeSource): Promise<number> {
      const deleted = await run('remove', async () => {
        const token = await getAccessToken();
        const uri = toGcsUri(source.key);
        // 旧スキーマの文書は ID を外部で採番しているため、ID ではなく URI で逆引きして消す
        const targets = (await listDocuments(token)).filter((d) => d.content?.uri === uri);
        let count = 0;
        for (const target of targets) {
          const res = await doFetch(`${API_BASE}/${target.name}`, {
            method: 'DELETE',
            headers: headers(token, false),
          });
          await ensureOk(res, 'document delete');
          count++;
        }
        return count;
      });

      // 索引を消せた後で metadata も消す。失敗しても警告だけにする。
      // 規則の外のキー（upsert が拒否するもの）では metadata の削除を飛ばす。
      const metadataKey = metadataPathOf(source.key);
      if (metadataKey !== null) {
        try {
          await getBlobStore().delete(metadataKey);
        } catch (e) {
          await logger.warn({
            event: 'knowledge_search.metadata_delete_failed',
            key: metadataKey,
            error: describeError(e),
          });
        }
      }
      return deleted;
    },

    findIndexed(sources: readonly KnowledgeSource[]): Promise<Set<string>> {
      return run('findIndexed', async () => {
        const indexed = new Set<string>();
        if (sources.length === 0) return indexed;
        const token = await getAccessToken();
        const docs = await listDocuments(token);
        const indexedUris = new Set(
          docs
            .filter((d) => Boolean(d.indexTime || d.indexStatus?.indexTime))
            .map((d) => d.content?.uri)
            .filter((u): u is string => Boolean(u)),
        );
        for (const s of sources) {
          if (indexedUris.has(toGcsUri(s.key))) indexed.add(s.key);
        }
        return indexed;
      });
    },
  };
}

export type DefaultVertexKnowledgeSearchOptions = Pick<
  VertexKnowledgeSearchOptions,
  'projectId' | 'location' | 'dataStoreId' | 'bucketName' | 'getBlobStore'
>;

/**
 * 本番用。GoogleAuth（cloud-platform スコープ）をここで 1 回だけ作る。
 * 作るだけで ADC の探索やトークン取得は行わず、search() などの最初の呼び出しで getClient / getAccessToken を呼ぶ。
 */
export function createDefaultVertexKnowledgeSearch(
  options: DefaultVertexKnowledgeSearchOptions,
): KnowledgeSearch {
  const auth = new GoogleAuth({ scopes: SCOPE });
  return createVertexKnowledgeSearch({
    ...options,
    getAccessToken: async () => {
      const client = await auth.getClient();
      const { token } = await client.getAccessToken();
      if (!token) throw new Error('アクセストークンを取得できませんでした');
      return token;
    },
    fetch: (input, init) => fetch(input, init),
  });
}
