// knowledge:reindex の本体（純粋なロジック。依存はすべて引数で受け取る）。
// 入口は run.reindex.ts（vitest）。実装の選択（getRepositories など）はそちらで行う。
import type { BlobStore } from '@/lib/blob/types';
import { getText } from '@/lib/blob';
import type { KnowledgeDocRepository } from '@/lib/data/types';
import { EmbeddingError } from '@/lib/embedding';
import { KnowledgeSearchError } from '@/lib/search/types';
import type { KnowledgeIndexStore, KnowledgeIndexer } from '@/lib/search/types';
import type { KnowledgeDoc } from '@/lib/types';
import type { ReindexOptions } from './cliArgs';

export const MISSING_BODY_MESSAGE = '本文ファイルが見つかりません';
export const GENERIC_FAILURE_MESSAGE = '索引への登録に失敗しました。サーバーのログを確認してください';
/** 429（rate_limit / quota）の再試行の最大回数と、待ち時間の既定（回数 × 10 秒）。 */
export const MAX_RATE_LIMIT_RETRIES = 3;
export const DEFAULT_RETRY_WAIT_MS = 10_000;
/** トークン数の概算: 文字数 × この値（日本語では 1 文字 ≒ 1 トークン前後とみなす近似）。 */
export const TOKENS_PER_CHAR = 1.0;

export interface ReindexDeps {
  docs: Pick<KnowledgeDocRepository, 'list' | 'update'>;
  /** dry-run の索引の集計用。省略すると集計しない（KNOWLEDGE_SEARCH が hybrid 以外のとき。hybrid の knowledgeIndex が対象でないため）。 */
  index?: Pick<KnowledgeIndexStore, 'listAll'>;
  /** --force の削除は removeBySource（revision が上がる経路）で行う。knowledgeIndex を直接消すと、他のインスタンスのキャッシュが古いままになる。 */
  search: Pick<KnowledgeIndexer, 'upsert' | 'removeBySource'>;
  blob: BlobStore;
  /** env.embeddingModel / env.embeddingDimensions（未設定は undefined）。dry-run のモデル不一致の判定に使う。model が未設定なら判定しない（EMBEDDING_PROVIDER=none など）。 */
  embeddingModel?: string;
  embeddingDimensions?: number;
  /** 進捗・結果の 1 行（stderr）。 */
  log: (line: string) => void;
  now?: () => number;
  /** 429 の待ち。テストでは即時に解決する関数を渡す。 */
  sleep?: (ms: number) => Promise<void>;
  /** attempt（1 から）回目の再試行の前に待つ時間（ミリ秒）。既定は attempt × 10 秒。 */
  retryWaitMs?: (attempt: number) => number;
}

export interface ReindexSummary {
  /** 処理対象（絞り込み後）の件数。 */
  total: number;
  embedded: number;
  reused: number;
  bm25Only: number;
  accepted: number;
  missingBody: number;
  failed: number;
}

export interface DryRunReport {
  total: number;
  totalChars: number;
  estimatedTokens: number;
  missingBody: number;
  /** 索引に埋め込みがあるが、model / dims が現在の設定と異なる件数。embeddingModel が未設定（EMBEDDING_PROVIDER=none など）、または索引を集計しないときは null（判定できない）。 */
  modelMismatch: number | null;
  /** 索引レコードが無い件数。索引を集計しないときは null。 */
  notIndexed: number | null;
  /** 索引はあるが埋め込みが無い（BM25 のみ）件数。索引を集計しないときは null。 */
  noVector: number | null;
  embeddingModel?: string;
  embeddingDimensions?: number;
}

export type ReindexResult =
  | { dryRun: true; report: DryRunReport }
  | { dryRun: false; summary: ReindexSummary };

/** 対象の文書を決める（--area、--limit。一覧の順のまま先頭から）。 */
export async function selectDocs(
  docsRepo: Pick<KnowledgeDocRepository, 'list'>,
  options: Pick<ReindexOptions, 'areaId' | 'limit'>,
): Promise<KnowledgeDoc[]> {
  const all = options.areaId !== undefined ? await docsRepo.list({ areaId: options.areaId }) : await docsRepo.list();
  return options.limit !== undefined ? all.slice(0, options.limit) : all;
}

function isRateLimit(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (error instanceof KnowledgeSearchError) candidates.push(error.cause);
  return candidates.some((c) => c instanceof EmbeddingError && (c.kind === 'rate_limit' || c.kind === 'quota'));
}

/** 失敗を、利用者（管理画面）に見せる文言にする。KnowledgeSearchError は message、それ以外は固定文言。 */
export function failureMessage(error: unknown): string {
  return error instanceof KnowledgeSearchError ? error.message : GENERIC_FAILURE_MESSAGE;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message}（原因: ${cause.message}）` : error.message;
  }
  return String(error);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runReindex(options: ReindexOptions, deps: ReindexDeps): Promise<ReindexResult> {
  const docs = await selectDocs(deps.docs, options);
  return options.dryRun ? { dryRun: true, report: await dryRun(docs, deps) } : { dryRun: false, summary: await reindex(docs, options, deps) };
}

async function dryRun(docs: KnowledgeDoc[], deps: ReindexDeps): Promise<DryRunReport> {
  const records = deps.index ? new Map((await deps.index.listAll()).map((r) => [r.docId, r])) : null;
  const canJudgeModel = records !== null && deps.embeddingModel !== undefined;
  const report: DryRunReport = {
    total: docs.length,
    totalChars: 0,
    estimatedTokens: 0,
    missingBody: 0,
    modelMismatch: canJudgeModel ? 0 : null,
    notIndexed: records ? 0 : null,
    noVector: records ? 0 : null,
    ...(deps.embeddingModel !== undefined ? { embeddingModel: deps.embeddingModel } : {}),
    ...(deps.embeddingDimensions !== undefined ? { embeddingDimensions: deps.embeddingDimensions } : {}),
  };
  for (const doc of docs) {
    const body = await getText(deps.blob, doc.gcsPath);
    if (body === null) report.missingBody++;
    else report.totalChars += body.length;

    if (records === null) continue;
    const record = records.get(doc.id);
    if (!record) report.notIndexed = (report.notIndexed ?? 0) + 1;
    else if (!record.embedding) report.noVector = (report.noVector ?? 0) + 1;
    else if (
      canJudgeModel &&
      (record.embedding.model !== deps.embeddingModel ||
        (deps.embeddingDimensions !== undefined && record.embedding.dims !== deps.embeddingDimensions))
    ) {
      report.modelMismatch = (report.modelMismatch ?? 0) + 1;
    }
  }
  report.estimatedTokens = Math.ceil(report.totalChars * TOKENS_PER_CHAR);
  deps.log(formatDryRun(report));
  return report;
}

export function formatDryRun(r: DryRunReport): string {
  return [
    '[reindex] dry-run（何も書き込みません）',
    `[reindex] 対象: ${r.total} 件、総文字数: ${r.totalChars}、トークン数（概算。文字数 × ${TOKENS_PER_CHAR.toFixed(1)} の近似）: 約 ${r.estimatedTokens}`,
    `[reindex] 本文の無い文書: ${r.missingBody} 件`,
    `[reindex] 現在の設定: model=${r.embeddingModel ?? '(未設定)'}、dimensions=${r.embeddingDimensions ?? '(未設定)'}`,
    r.notIndexed === null
      ? '[reindex] 索引の集計: 行いません（KNOWLEDGE_SEARCH=hybrid のときだけ、hybrid の索引を集計できます）'
      : `[reindex] モデル不一致（索引の埋め込みが現在の設定と異なる）: ${r.modelMismatch === null ? '判定できない（EMBEDDING_PROVIDER=none）' : `${r.modelMismatch} 件`}、` +
        `索引未作成: ${r.notIndexed} 件、埋め込みなし（BM25 のみ）: ${r.noVector} 件`,
  ].join('\n');
}

type DocResult = 'created' | 'reused' | 'none' | 'accepted' | 'missingBody' | 'failed';

async function reindex(docs: KnowledgeDoc[], options: ReindexOptions, deps: ReindexDeps): Promise<ReindexSummary> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const waitMs = deps.retryWaitMs ?? ((attempt: number) => attempt * DEFAULT_RETRY_WAIT_MS);
  const summary: ReindexSummary = { total: docs.length, embedded: 0, reused: 0, bm25Only: 0, accepted: 0, missingBody: 0, failed: 0 };

  const processOne = async (doc: KnowledgeDoc): Promise<DocResult> => {
    try {
      const body = await getText(deps.blob, doc.gcsPath);
      if (body === null) {
        await deps.docs.update(doc.id, { syncStatus: 'failed', syncError: MISSING_BODY_MESSAGE });
        return 'missingBody';
      }
      // 再利用を防いで作り直す（埋め込みも作り直す）。検索の側を通して消す（revision が上がり、他のインスタンスのキャッシュも更新される）
      if (options.force) await deps.search.removeBySource({ key: doc.gcsPath });

      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await deps.search.upsert({ docId: doc.id, areaId: doc.areaId, source: { key: doc.gcsPath } });
          break;
        } catch (error) {
          if (!isRateLimit(error) || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
          const wait = waitMs(attempt + 1);
          deps.log(`[reindex] ${doc.id}: 埋め込みの上限（429）。${Math.round(wait / 1000)} 秒待って再試行します（${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}）`);
          await sleep(wait);
        }
      }

      if (result.status === 'indexed') {
        await deps.docs.update(doc.id, { syncStatus: 'synced', syncedAt: now(), syncError: null });
        return result.embedding === 'created' ? 'created' : result.embedding === 'reused' ? 'reused' : 'none';
      }
      await deps.docs.update(doc.id, { syncStatus: 'pending', syncedAt: null, syncError: null });
      return 'accepted';
    } catch (error) {
      deps.log(`[reindex] ${doc.id}: 失敗の詳細: ${errorText(error)}`);
      try {
        await deps.docs.update(doc.id, { syncStatus: 'failed', syncError: failureMessage(error) });
      } catch (updateError) {
        deps.log(`[reindex] ${doc.id}: failed の記録にも失敗しました: ${errorText(updateError)}`);
      }
      return 'failed';
    }
  };

  for (const [i, doc] of docs.entries()) {
    const result = await processOne(doc);
    switch (result) {
      case 'created': summary.embedded++; break;
      case 'reused': summary.reused++; break;
      case 'none': summary.bm25Only++; break;
      case 'accepted': summary.accepted++; break;
      case 'missingBody': summary.missingBody++; break;
      case 'failed': summary.failed++; break;
    }
    deps.log(`[reindex] ${i + 1}/${docs.length} ${doc.id} ${result}`);
  }
  deps.log(formatSummary(summary));
  return summary;
}

export function formatSummary(s: ReindexSummary): string {
  return (
    `[reindex] 完了: 対象 ${s.total} 件 { embedded(created): ${s.embedded}, reused: ${s.reused}, bm25Only(none): ${s.bm25Only}, ` +
    `accepted: ${s.accepted}, missingBody: ${s.missingBody}, failed: ${s.failed} }`
  );
}
