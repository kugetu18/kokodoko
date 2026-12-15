// env（cli.mjs が写した値）から run の設定を作り、run ID を決める。
import { join } from 'node:path';
import { DEFAULT_LIMIT, parseLimit } from './cliArgs';

export interface RunConfig {
  runId: string;
  startedAt: string;
  /** --real: seed をせず、既存の索引に質問を流す。 */
  real: boolean;
  limit: number | 'all';
  /** --real のときの質問の JSON のパス（seed ありでは null）。 */
  questionsPath: string | null;
  /** 出力先の親ディレクトリ（既定 app/eval-results）。run は <outBase>/knowledge/<runId>/ に出る。 */
  outBase: string;
  outDir: string;
  /** 実行時の KNOWLEDGE_SEARCH / BLOB_STORE / DATA_STORE / EMBEDDING_PROVIDER の指定（記録用。未設定は null）。 */
  knowledgeSearch: string | null;
  blobStore: string | null;
  dataStore: string | null;
  embeddingProvider: string | null;
}

type Env = Record<string, string | undefined>;

/** UTC の日時（例 20261014T053012Z）。 */
export function formatRunTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

function sanitize(part: string): string {
  return part.replace(/[^A-Za-z0-9._-]+/g, '-');
}

/** `<UTC 日時>_<seed|real>_<KNOWLEDGE_SEARCH>` */
export function buildRunId(args: { date: Date; real: boolean; knowledgeSearch: string | null }): string {
  return [formatRunTimestamp(args.date), args.real ? 'real' : 'seed', sanitize(args.knowledgeSearch ?? 'default')].join('_');
}

function trimmed(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

export function readRunConfig(env: Env, now: Date, appDir: string): RunConfig {
  const real = trimmed(env, 'EVAL_KNOWLEDGE_REAL') === '1';
  const knowledgeSearch = trimmed(env, 'KNOWLEDGE_SEARCH') ?? null;
  const blobStore = trimmed(env, 'BLOB_STORE') ?? null;
  const dataStore = trimmed(env, 'DATA_STORE') ?? null;
  const embeddingProvider = trimmed(env, 'EMBEDDING_PROVIDER')?.toLowerCase() ?? null;

  const rawLimit = trimmed(env, 'EVAL_KNOWLEDGE_LIMIT');
  const limit = rawLimit === undefined ? parseLimit(DEFAULT_LIMIT) : parseLimit(rawLimit);

  let questionsPath: string | null = null;
  if (real) {
    questionsPath = trimmed(env, 'EVAL_KNOWLEDGE_QUESTIONS') ?? null;
    if (questionsPath === null) throw new Error('--real には --questions <質問の JSON> が必要です（EVAL_KNOWLEDGE_QUESTIONS が未設定）');
  } else if (blobStore !== 'memory') {
    // 合成データを実際のバケットに書かないための確認（env の既定は gcs なので、未設定も拒否する）
    throw new Error(
      `seed ありの実行は BLOB_STORE=memory が必要です（現在 ${blobStore ?? '未設定（既定の gcs）'}）。実際の索引に流すなら --real を使ってください。`,
    );
  } else if (dataStore !== 'memory') {
    // hybrid の索引（knowledgeIndex）は DATA_STORE の先に書かれる。env の既定は firestore なので、未設定も拒否する
    throw new Error(
      `seed ありの実行は DATA_STORE=memory が必要です（現在 ${dataStore ?? '未設定（既定の firestore）'}）。合成データを実際の索引（knowledgeIndex）に書かないためです。実際の索引に流すなら --real を使ってください。`,
    );
  }

  const runId = buildRunId({ date: now, real, knowledgeSearch });
  const outBase = trimmed(env, 'EVAL_OUT_DIR') ?? join(appDir, 'eval-results');
  return {
    runId,
    startedAt: now.toISOString(),
    real,
    limit,
    questionsPath,
    outBase,
    outDir: join(outBase, 'knowledge', runId),
    knowledgeSearch,
    blobStore,
    dataStore,
    embeddingProvider,
  };
}
