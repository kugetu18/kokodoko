// vitest の入口（run）。cli.mjs が env（REINDEX_*）を写してから `vitest run --config vitest.reindex.config.mts` で起動する。
// 実装の選択は本番と同じ取得関数（getRepositories / getBlobStore / getKnowledgeSearch）で行うので、
// 接続先は実行するシェルの環境変数で決まる。失敗が 1 件でもあれば例外にして終了コードを非 0 にする。
import { it } from 'vitest';
import { getBlobStore } from '@/lib/blob';
import { getRepositories } from '@/lib/data';
import { getEmbeddingClient } from '@/lib/embedding';
import { env } from '@/lib/env';
import { getKnowledgeSearch } from '@/lib/search';
import { assertForceAllowed, readReindexOptions } from './cliArgs';
import { runReindex } from './plan';

it('knowledge:reindex: run', async () => {
  const options = readReindexOptions(process.env);
  const log = (line: string) => process.stderr.write(`${line}\n`);
  const knowledgeSearch = env.knowledgeSearch;
  log(
    `[reindex] 開始: ${options.dryRun ? 'dry-run' : '書き込みあり'}、area=${options.areaId ?? '(全件)'}、force=${options.force}、limit=${options.limit ?? '(なし)'}、` +
      `DATA_STORE=${env.dataStore}、BLOB_STORE=${env.blobStore}、KNOWLEDGE_SEARCH=${knowledgeSearch}`,
  );
  // NODE_ENV=test で動くので、メモリ実装の本番ガードは効かない。メモリ実装では何も永続化されないので気づけるようにする（拒否はしない）
  if (env.dataStore === 'memory' || env.blobStore === 'memory') {
    log('[reindex] 警告: メモリ実装です。本番のデータには書き込みません（DATA_STORE か BLOB_STORE が memory）');
  }
  // hybrid 以外では、--force の削除と dry-run の索引の集計が hybrid の索引（knowledgeIndex）を対象にしてしまうので行わない
  assertForceAllowed(options.force, knowledgeSearch, process.env.EMBEDDING_PROVIDER);
  const hybrid = knowledgeSearch === 'hybrid';

  let embeddingModel = env.embeddingModel;
  let embeddingDimensions = env.embeddingDimensions;
  if (options.dryRun && hybrid) {
    // dry-run でも埋め込みの設定（EMBEDDING_PROVIDER / EMBEDDING_MODEL / GEMINI_*）を検証する。クライアントを作るだけで通信はしない。
    // 誤りがあれば throw して終了コードが非 0 になる。provider が none（null）ならモデルは判定できない
    if (getEmbeddingClient() === null) {
      embeddingModel = undefined;
      embeddingDimensions = undefined;
    }
  }

  const repos = getRepositories();
  const result = await runReindex(options, {
    docs: repos.knowledgeDocs,
    // 索引の集計は hybrid のときだけ（knowledgeIndex は hybrid の索引）
    ...(hybrid ? { index: repos.knowledgeIndex } : {}),
    // dry-run では検索（埋め込み）の実装を作らない
    search: options.dryRun
      ? {
          upsert: async () => {
            throw new Error('dry-run では upsert を呼びません');
          },
          removeBySource: async () => {
            throw new Error('dry-run では removeBySource を呼びません');
          },
        }
      : getKnowledgeSearch(),
    blob: getBlobStore(),
    embeddingModel,
    embeddingDimensions,
    log,
  });

  if (!result.dryRun && result.summary.failed > 0) {
    throw new Error(`${result.summary.failed} 件の文書の索引作成に失敗しました（上のログと管理画面の syncError を確認してください）`);
  }
});
