// cli.mjs の引数の解釈（純関数）。cli.mjs から Node の型除去で直接読み込むので、
// このファイルは node: の組み込みモジュールだけを import し、型だけで消える構文だけを使う。
import { parseArgs } from 'node:util';

export const RUN_ENTRY = 'scripts/reindex-knowledge/run.reindex.ts';
/** 引数を子プロセスへ渡す env の接頭辞。親の同名の変数は子に渡さない（buildChildEnv）。 */
export const ENV_PREFIX = 'REINDEX_';

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export const USAGE = `使い方（app/ で実行）:
  npm run knowledge:reindex -- [--dry-run] [--area <エリア ID>] [--force] [--limit <N>]
  node scripts/reindex-knowledge/cli.mjs --help

ナレッジの索引（KNOWLEDGE_SEARCH=hybrid の knowledgeIndex）を一括で作る。syncStatus に関わらず全件を処理する。
upsert は冪等で、本文の内容・モデル・次元が前回と同じなら埋め込みを再利用する。
成功した文書は syncStatus を synced（indexed）または pending（accepted）に、失敗した文書は failed と原因の文言に更新する。

オプション:
  --dry-run          何も書き込まない。対象件数・総文字数・トークン数の概算・本文の無い件数・
                     モデル不一致と索引未作成の件数を表示する（埋め込みは呼ばない。通信もしない。
                     ただし EMBEDDING_PROVIDER などの設定は検証し、誤りがあれば失敗する）。
                     EMBEDDING_PROVIDER=none（モデル未設定）ではモデル不一致を判定できない。
                     KNOWLEDGE_SEARCH が hybrid 以外のときは、索引の集計を行わない
  --area <ID>        そのエリアの文書だけを処理する（横断のナレッジは _global）
  --force            索引を削除してから作り直す（埋め込みも作り直す。モデルを変えたとき用）。
                     検索の側から消す（revision が上がる）。KNOWLEDGE_SEARCH=hybrid のときだけ使える（それ以外は終了コード 2）。
                     EMBEDDING_PROVIDER=none とは併用できない（終了コード 2）
  --limit <N>        先頭から N 件だけ処理する（createdAt 降順の一覧の先頭）
  -h, --help         この説明を出す

環境変数:
  接続先と認証（DATA_STORE / BLOB_STORE / KNOWLEDGE_SEARCH / FIRESTORE_PROJECT_ID / GCS_BUCKET / EMBEDDING_* /
  GEMINI_* など、ADC を含む）は、実行するシェルの環境変数をそのまま引き継ぐ（.env.local は読まない。
  必要なら export してから実行する）。${ENV_PREFIX}* は引き継がない（オプションで指定する）。
  DATA_STORE か BLOB_STORE が memory のときは、メモリ実装なので本番のデータには書き込まない（開始時に警告を出す）。

終了コード: 失敗（failed）が 1 件でもあれば 1。引数の誤りは 2。
`;

/** 子プロセスで解釈する実行の指定。 */
export interface ReindexOptions {
  dryRun: boolean;
  /** 指定すると、そのエリアの文書だけを処理する。 */
  areaId?: string;
  force: boolean;
  /** 指定すると、先頭の N 件だけを処理する。 */
  limit?: number;
}

/** KNOWLEDGE_SEARCH の実効値（env.ts と同じ: 未設定・空白は hybrid、小文字）。 */
export function resolveKnowledgeSearch(env: Record<string, string | undefined>): string {
  return (env.KNOWLEDGE_SEARCH?.trim() || 'hybrid').toLowerCase();
}

const FORCE_WITH_NO_EMBEDDING_MESSAGE =
  '--force は埋め込みを作り直すためのもの。EMBEDDING_PROVIDER=none では保存済みのベクトルを捨てるだけなので使えません';

/**
 * --force は hybrid の索引（knowledgeIndex）を作り直す操作なので、KNOWLEDGE_SEARCH=hybrid のときだけ許す。
 * vertex などでは、hybrid の索引だけが消えて別の実装に upsert される。
 * また EMBEDDING_PROVIDER=none では、先に消したレコードのベクトルを引き継げず捨てるだけになるので拒否する。cli.mjs（終了コード 2）と run.reindex.ts の両方で呼ぶ。
 */
export function assertForceAllowed(force: boolean, knowledgeSearch: string, embeddingProvider?: string): void {
  if (force && knowledgeSearch !== 'hybrid') {
    throw new CliUsageError(`--force は KNOWLEDGE_SEARCH=hybrid のときだけ使えます（現在 ${knowledgeSearch}）`);
  }
  // 未設定は none とは見なさない（hybrid では getEmbeddingClient が「指定してください」と失敗する）
  if (force && embeddingProvider?.trim().toLowerCase() === 'none') {
    throw new CliUsageError(FORCE_WITH_NO_EMBEDDING_MESSAGE);
  }
}

export type CliCommand = { kind: 'help' } | { kind: 'run'; env: Record<string, string>; entry: string };

export function parsePositiveInt(name: string, raw: string): number {
  const value = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value < 1) {
    throw new CliUsageError(`${name} は 1 以上の整数で指定してください（"${raw}"）`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: 'boolean', short: 'h' },
        'dry-run': { type: 'boolean' },
        force: { type: 'boolean' },
        area: { type: 'string' },
        limit: { type: 'string' },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values;
  if (v.help) return { kind: 'help' };

  const env: Record<string, string> = { NODE_ENV: 'test' };
  if (v['dry-run']) env.REINDEX_DRY_RUN = '1';
  if (v.force) env.REINDEX_FORCE = '1';
  if (v.area !== undefined) {
    const area = v.area.trim();
    if (area === '') throw new CliUsageError('--area にはエリア ID を指定してください');
    env.REINDEX_AREA = area;
  }
  if (v.limit !== undefined) env.REINDEX_LIMIT = String(parsePositiveInt('--limit', v.limit));
  return { kind: 'run', env, entry: RUN_ENTRY };
}

/**
 * 子プロセス（vitest）に渡す env。親の REINDEX_* は外し（前の作業で export したままの値が黙って効かないように）、
 * オプションから作った値（command.env）だけを入れる。それ以外（接続先・認証・EMBEDDING_* など）はそのまま引き継ぐ。
 */
export function buildChildEnv(
  command: { env: Record<string, string> },
  parentEnv: Record<string, string | undefined>,
): { env: Record<string, string>; notices: string[] } {
  const env: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    if (key.startsWith(ENV_PREFIX)) {
      dropped.push(key);
      continue;
    }
    env[key] = value;
  }
  const ignored = dropped.filter((k) => !(k in command.env)).sort();
  const notices =
    ignored.length > 0 ? [`環境変数 ${ignored.join(', ')} は引き継ぎません（オプションで指定してください）。`] : [];
  return { env: { ...env, ...command.env }, notices };
}

/** parseCliArgs が書いた REINDEX_* から実行の指定を戻す（run.reindex.ts 用）。値が不正なら例外。 */
export function readReindexOptions(env: Record<string, string | undefined>): ReindexOptions {
  const area = env.REINDEX_AREA?.trim();
  const limitRaw = env.REINDEX_LIMIT;
  return {
    dryRun: env.REINDEX_DRY_RUN === '1',
    force: env.REINDEX_FORCE === '1',
    ...(area ? { areaId: area } : {}),
    ...(limitRaw !== undefined && limitRaw !== '' ? { limit: parsePositiveInt('REINDEX_LIMIT', limitRaw) } : {}),
  };
}
