/**
 * Cloud Logging（REST の entries:list）による ChatLogQuery 実装。
 *
 * @google-cloud/logging の gRPC 経路で "undefined undefined: undefined" エラーが
 * 出た実績があるため（logger.ts のコメント参照）、REST API
 * （https://logging.googleapis.com/v2/entries:list）を直接叩く。
 *
 * 環境変数は読まない（プロジェクト・サービス名は生成時に受け取る）。認証ライブラリを使うのは本番用ファクトリ
 * （createDefaultCloudLoggingChatLogQuery）だけで、注入版の createCloudLoggingChatLogQuery は認証ヘッダと fetch を
 * 受け取る。認証は logging.read スコープのヘッダを getRequestHeaders が返す前提
 * （本番は ADC。サービスアカウントに roles/logging.viewer が要る）。
 * 失敗は ChatLogQueryError（中立な文言）に包み、応答本文などの詳細は cause とサーバーログ（warn）にだけ出す。
 */
import { GoogleAuth } from 'google-auth-library';
import { logger } from '@/lib/logger';
import {
  buildCountFilter,
  buildErrorFilter,
  buildNoHitFilter,
  buildRecentFilter,
  parseEntry,
  parseErrorEntry,
} from './cloudLoggingParse';
import type { RawLogEntry } from './cloudLoggingParse';
import { ChatLogQueryError } from './types';
import type { ChatLogQuery, ChatLogQueryOperation } from './types';

const SCOPE = 'https://www.googleapis.com/auth/logging.read';

export const LOGGING_ENDPOINT = 'https://logging.googleapis.com/v2/entries:list';

/** 件数取得のページング: 1 ページ 1000 件 × 最大 10 ページ = 10,000 件で打ち切る。 */
export const COUNT_PAGE_SIZE = 1000;
export const MAX_PAGES = 10;

/** HTTP エラー時に cause とログへ残す応答本文の最大文字数。 */
const ERROR_BODY_MAX = 500;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CloudLoggingChatLogQueryOptions {
  /** ログを読むプロジェクト（resourceNames の projects/{projectId}）。 */
  projectId: string;
  /** Cloud Run のサービス名（resource.labels.service_name）。 */
  serviceName: string;
  /** 認証ヘッダ（Authorization など）を返す。引数は呼び出す URL。 */
  getRequestHeaders: (url: string) => Promise<Record<string, string>>;
  fetch: FetchLike;
}

interface ListEntriesResponse {
  entries?: RawLogEntry[];
  nextPageToken?: string;
}

interface ListEntriesOptions {
  filter: string;
  pageSize: number;
  // 単発取得なら false、件数取得などで全件巡回したい時のみ true。
  paginate?: boolean;
}

interface ListEntriesResult {
  entries: RawLogEntry[];
  /** MAX_PAGES 読んでもまだ次のページがあった。 */
  truncated: boolean;
}

function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createCloudLoggingChatLogQuery(
  options: CloudLoggingChatLogQueryOptions,
): ChatLogQuery {
  const { projectId, serviceName, getRequestHeaders } = options;
  const doFetch = options.fetch;

  async function listEntries(opts: ListEntriesOptions): Promise<ListEntriesResult> {
    const headers = await getRequestHeaders(LOGGING_ENDPOINT);
    const collected: RawLogEntry[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const body: Record<string, unknown> = {
        resourceNames: [`projects/${projectId}`],
        filter: opts.filter,
        orderBy: 'timestamp desc',
        pageSize: opts.pageSize,
      };
      if (pageToken) body.pageToken = pageToken;

      const res = await doFetch(LOGGING_ENDPOINT, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let text = '';
        try {
          text = await res.text();
        } catch {
          // 本文が読めなくてもステータスだけで報告する
        }
        // この Error は cause とログにだけ入る（ChatLogQueryError の message には出さない）
        throw new Error(`Cloud Logging API ${res.status}: ${text.slice(0, ERROR_BODY_MAX)}`);
      }
      const data = (await res.json()) as ListEntriesResponse;
      if (data.entries) collected.push(...data.entries);

      if (!opts.paginate || !data.nextPageToken) return { entries: collected, truncated: false };
      pageToken = data.nextPageToken;
    }
    // MAX_PAGES 読み切った時点で次のページがある（ここに来るのは paginate かつ nextPageToken ありのときだけ）
    return { entries: collected, truncated: true };
  }

  /** 失敗を ChatLogQueryError に包み、詳細を warn に出す。 */
  async function run<T>(operation: ChatLogQueryOperation, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ChatLogQueryError) throw e;
      await logger.warn({
        event: 'ops.log_query_failed',
        operation,
        error: describeError(e),
      });
      throw new ChatLogQueryError(operation, undefined, { cause: e });
    }
  }

  return {
    recentChats({ limit }) {
      return run('recentChats', async () => {
        const { entries } = await listEntries({
          filter: buildRecentFilter(serviceName),
          pageSize: limit,
        });
        return { supported: true as const, value: entries.map(parseEntry) };
      });
    },

    noHitChats({ limit, since }) {
      return run('noHitChats', async () => {
        const { entries } = await listEntries({
          filter: buildNoHitFilter(serviceName, since),
          pageSize: limit,
        });
        return { supported: true as const, value: entries.map(parseEntry) };
      });
    },

    errorChats({ limit, since }) {
      return run('errorChats', async () => {
        const { entries } = await listEntries({
          filter: buildErrorFilter(serviceName, since),
          pageSize: limit,
        });
        return { supported: true as const, value: entries.map(parseErrorEntry) };
      });
    },

    // Cloud Logging には count 専用 API がないため、全件を巡回して長さを返す。
    // 小規模（1 日 1,000 件未満想定）なら 1 ページに収まる。
    countChats({ since }) {
      return run('countChats', async () => {
        const { entries, truncated } = await listEntries({
          filter: buildCountFilter(serviceName, since),
          pageSize: COUNT_PAGE_SIZE,
          paginate: true,
        });
        return { supported: true as const, value: { count: entries.length, truncated } };
      });
    },
  };
}

export interface DefaultCloudLoggingChatLogQueryOptions {
  /** ログを読むプロジェクト（resourceNames の projects/{projectId}）。 */
  projectId: string;
  /** Cloud Run のサービス名（resource.labels.service_name）。 */
  serviceName: string;
}

/**
 * 本番用。GoogleAuth（logging.read スコープ）をここで 1 回だけ作る。
 * 作るだけで ADC の探索やトークン取得は行わず、最初の照会で getClient / getRequestHeaders を呼ぶ。
 */
export function createDefaultCloudLoggingChatLogQuery(
  options: DefaultCloudLoggingChatLogQueryOptions,
): ChatLogQuery {
  const auth = new GoogleAuth({ scopes: SCOPE });
  return createCloudLoggingChatLogQuery({
    ...options,
    getRequestHeaders: async (url) => {
      const client = await auth.getClient();
      // google-auth-library 9 は Record<string,string>、10 以降は WHATWG の Headers を返す。どちらも受けて
      // 素のオブジェクトにコピーする（Headers を {...} でスプレッドすると空になり、認証ヘッダが黙って消える）。
      const headers: unknown = await client.getRequestHeaders(url);
      if (headers instanceof Headers) return Object.fromEntries(headers.entries());
      return { ...(headers as Record<string, string>) };
    },
    fetch: (input, init) => fetch(input, init),
  });
}
