// cli.mjs の引数の解釈（純関数）。cli.mjs から Node の型除去で直接読み込むので、
// このファイルは node: の組み込みモジュールだけを import し、型だけで消える構文だけを使う（eval-chat/cliArgs.ts と同じ）。
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const RUN_ENTRY = 'scripts/eval-knowledge/run.eval-knowledge.ts';
export const DEFAULT_LIMIT = 'all';

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export const USAGE = `使い方（app/ で実行）:
  npm run eval:knowledge -- [--limit <N|all>] [--out <ディレクトリ>]
  npm run eval:knowledge -- --real --questions <質問の JSON> [--limit <N|all>] [--out <ディレクトリ>]
  node scripts/eval-knowledge/cli.mjs --help

ナレッジ検索（KnowledgeSearch）の測定。LLM は使わず、検索を直接呼ぶ。
合成データ（架空の科学館の文書と質問）で、正解の文書が上位 3 件に入る率（hit@3）・MRR・スコアの分布と、
最小スコアの足切りを動かしたときの表を出す。

オプション:
  --limit <N|all>            質問数（既定 ${DEFAULT_LIMIT}。種類ごとに均等に抜く）
  --real                     seed をしない。既存の索引に --questions の質問を流す（索引・BlobStore は書き換えない）
  --questions <パス>         --real のときの質問の JSON（必須）。[{ "text", "areaId", "expectedDocIds", "category"?, "id"? }, ...]。
                             expectedDocIds が空の質問は「該当なし」として扱う。--real なしでは指定できない
  --out <ディレクトリ>       出力先の親（既定 app/eval-results。run は <out>/knowledge/<runId>/ に summary.md と result.json が出る）
  --help, -h                 この説明

環境変数（シェルの環境をそのまま引き継ぐ。.env.local は読まない。eval:chat と同じ）:
  KNOWLEDGE_SEARCH           検索の実装（hybrid | memory | vertex）。seed ありでは未設定なら hybrid にする
                             （アプリの既定と同じ。memory は空白区切りの語の一致で、日本語はほぼ当たらないので、明示したときだけ使う）
  EMBEDDING_PROVIDER         hybrid のとき。seed ありでは未設定なら none にする（BM25 のみの測定）。gemini にすると埋め込みも測る
                             （GEMINI_* と EMBEDDING_MODEL が要る。実際に API を呼ぶ）
  DATA_STORE, BLOB_STORE     seed ありでは memory 以外は拒否する（hybrid の索引は DATA_STORE の先の knowledgeIndex に、
                             文書は BlobStore に書かれるので、合成データを実際の Firestore やバケットに書かないため）。
                             未設定なら memory にする。--real では書かないので、実際の設定をそのまま使う
  EVAL_* は引き継がない（オプションで指定する）。
`;

export interface CliHelpCommand {
  kind: 'help';
}
export interface CliRunCommand {
  kind: 'run';
  env: Record<string, string>;
  entry: string;
  real: boolean;
}
export type CliCommand = CliHelpCommand | CliRunCommand;

export interface CliContext {
  /** 相対パスの基準（npm run なら INIT_CWD）。 */
  cwd: string;
  env: Record<string, string | undefined>;
}

export function parsePositiveInt(name: string, raw: string): number {
  const value = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(value) || value < 1) {
    throw new CliUsageError(`${name} は 1 以上の整数で指定してください（"${raw}"）`);
  }
  return value;
}

export function parseLimit(raw: string): number | 'all' {
  if (raw.trim().toLowerCase() === 'all') return 'all';
  return parsePositiveInt('--limit', raw);
}

export function parseCliArgs(argv: readonly string[], context: CliContext): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: 'boolean', short: 'h' },
        real: { type: 'boolean' },
        limit: { type: 'string' },
        questions: { type: 'string' },
        out: { type: 'string' },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values;
  if (v.help) return { kind: 'help' };

  const real = v.real === true;
  if (real && (v.questions === undefined || v.questions.trim() === '')) {
    throw new CliUsageError('--real には --questions <質問の JSON> が必要です');
  }
  if (!real && v.questions !== undefined) {
    throw new CliUsageError('--questions は --real のときだけ指定できます（合成データの質問は固定です）');
  }

  const toAbs = (p: string) => (isAbsolute(p) ? p : resolve(context.cwd, p));
  const env: Record<string, string> = { NODE_ENV: 'test' };
  env.EVAL_KNOWLEDGE_LIMIT = String(v.limit !== undefined ? parseLimit(v.limit) : DEFAULT_LIMIT);
  if (real) {
    env.EVAL_KNOWLEDGE_REAL = '1';
    env.EVAL_KNOWLEDGE_QUESTIONS = toAbs(v.questions as string);
  }
  if (v.out !== undefined) env.EVAL_OUT_DIR = toAbs(v.out);
  return { kind: 'run', env, entry: RUN_ENTRY, real };
}

// ---- 子プロセスに渡す env ----

export interface ChildEnv {
  env: Record<string, string>;
  /** stderr に出す注意（1 行ずつ）。 */
  notices: string[];
}

/**
 * 子プロセス（vitest）に渡す env を組み立てる。
 *  - 親の EVAL_* は外す（前の作業で export したままの値が黙って効かないように）。オプションから作った値（command.env）だけを入れる。
 *  - seed ありでは、DATA_STORE と BLOB_STORE が未設定なら memory にする（合成データを実際の Firestore やバケットに書かないため）。
 *    KNOWLEDGE_SEARCH が未設定なら hybrid（アプリの既定）にし、hybrid で EMBEDDING_PROVIDER が未設定なら none（BM25 のみ）にする。
 *    設定されている値は変えない（memory 以外の DATA_STORE / BLOB_STORE は、実行側が拒否する）。
 *  - それ以外はそのまま引き継ぐ。
 */
export function buildChildEnv(command: CliRunCommand, parentEnv: Record<string, string | undefined>): ChildEnv {
  const env: Record<string, string> = {};
  const notices: string[] = [];
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    if (key.startsWith('EVAL_')) {
      dropped.push(key);
      continue;
    }
    env[key] = value;
  }
  const ignored = dropped.filter((k) => !(k in command.env)).sort();
  if (ignored.length > 0) {
    notices.push(`環境変数 ${ignored.join(', ')} は引き継ぎません（オプションで指定してください）。`);
  }
  if (!command.real) {
    const fill = (name: string, value: string, reason: string) => {
      if (env[name] === undefined || env[name].trim() === '') {
        env[name] = value;
        notices.push(`${name} が未設定なので ${value} にします（${reason}）。`);
      }
    };
    fill('DATA_STORE', 'memory', '合成データを実際の索引に書かないため');
    fill('BLOB_STORE', 'memory', '合成データを実際のバケットに書かないため');
    fill('KNOWLEDGE_SEARCH', 'hybrid', 'アプリの既定。memory にするなら明示してください');
    if (env.KNOWLEDGE_SEARCH.trim().toLowerCase() === 'hybrid') {
      fill('EMBEDDING_PROVIDER', 'none', 'BM25 のみの測定。埋め込みも測るなら gemini を指定してください');
    }
  }
  return { env: { ...env, ...command.env }, notices };
}
