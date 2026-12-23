// cli.mjs の引数の解釈（純関数）。cli.mjs から Node の型除去で直接読み込むので、
// このファイルは node: の組み込みモジュールだけを import し、型だけで消える構文だけを使う。
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const PROVIDERS = ['gemini', 'openai', 'anthropic'] as const;
export type EvalProvider = (typeof PROVIDERS)[number];
export const EFFORTS = ['none', 'low', 'medium', 'high'] as const;

export const DEFAULT_LIMIT = 40;
export const DEFAULT_RUNS = 1;
export const RUN_ENTRY = 'scripts/eval-chat/run.eval.ts';
export const COMPARE_ENTRY = 'scripts/eval-chat/compare.eval.ts';

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export const USAGE = `使い方（app/ で実行）:
  npm run eval:chat -- --provider <gemini|openai|anthropic> --model <ID> [オプション]
  npm run eval:chat -- --compare <run のディレクトリ>,<run のディレクトリ>[,...] [--out <ディレクトリ>]
  node scripts/eval-chat/cli.mjs --help

run のオプション:
  --provider <名前>          gemini | openai | anthropic（必須）
  --model <ID>               モデル ID（必須。LLM_MODEL に写す）
  --effort <値>              none | low | medium | high（LLM_EFFORT に写す。省略時は環境の LLM_EFFORT、
                             それも無ければ none）
  --limit <N|all>            問題数（既定 ${DEFAULT_LIMIT}。種類ごとに均等に抜く。all で全問）
  --include-all <種類,...>   先に全問を入れる問題の種類（カンマ区切り。例 multilingual,none）。残りの枠は
                             ほかの種類から均等に埋める。limit が足りなければ、挙げた種類の中から均等に抜く
                             foreignNone（外国語の該当なし 24 問）・foreignPlace（外国語で案内所 6 問）・
                             nonPlace（種類の判定 36 問: 場所を聞かない質問と、まぎらわしい質問。日英中韓
                             9 問ずつ）・groundedFact（時間・料金がナレッジにある質問 10 問。この問題の
                             ときだけナレッジが当たる）は、ここで挙げたときだけ選ぶ（--limit all でも）。nonPlace と groundedFact は
                             スキーマ適合率・refusal・遅延・費用など全チャットの指標には含める。例:
                               --include-all foreignNone,foreignPlace --limit 30（その 30 問だけ）
                               --include-all multilingual,foreignNone,foreignPlace --limit 60
                                 （外国語の場所と該当なしの 60 問だけ）
                               --include-all nonPlace --limit 36（その 36 問だけ）
                               --include-all nonPlace --limit all（指定なしの全問 324 問に足して 360 問）
                               --include-all nonPlace,groundedFact --limit all（さらに 10 問足して 370 問）
  --runs <N>                 同じ問題を流す回数（既定 ${DEFAULT_RUNS}）
  --seed <N>                 データと問題のシード（既定 20261001）
  --label <文字列>           run.json と比較表に載せる名札
  --out <ディレクトリ>       出力先の親（既定 app/eval-results。run は <out>/<runId>/ に出る）
  --chats-per-minute <N>     毎分のチャット数の上限（既定 anthropic 12、ほか 15）
  --concurrency <N>          並列数（既定 2）

compare のオプション:
  --compare <dir,...>        run.json を含むディレクトリ（2 つ以上）を横並びにして compare.md を書く
  --out <ディレクトリ>       compare.md の出力先（既定 app/eval-results/compare_<UTC 日時>/）

環境変数:
  API キー（ANTHROPIC_API_KEY / OPENAI_API_KEY、Gemini は GEMINI_PROJECT_ID / GEMINI_LOCATION と ADC）と接続先（ANTHROPIC_BASE_URL /
    OPENAI_BASE_URL）はそのまま引き継ぐ。接続先のホスト名は run の開始時に stderr に出す（キーは出さない）。
  単価: 単価表にあるモデルは常に表の単価を使う。表に無いモデルだけ LLM_PRICE_INPUT_PER_M_USD /
    LLM_PRICE_OUTPUT_PER_M_USD（と LLM_PRICE_CACHED_INPUT_PER_M_USD / LLM_PRICE_CACHE_WRITE_PER_M_USD）を使う。
    LLM_PRICE_* は route には渡さない（評価の費用は評価側で計算する）。為替は COST_ESTIMATE_USD_JPY（既定 150）
  EVAL_* は引き継がない（オプションで指定する）。例外は EVAL_FAKE_PROVIDER=1 だけ:
  EVAL_FAKE_PROVIDER=1       実行器の確認用。LLM を呼ばず、正解どおりに答える偽の provider で流す
`;

export interface CliRunCommand {
  kind: 'run';
  env: Record<string, string>;
  entry: string;
}
export interface CliCompareCommand {
  kind: 'compare';
  env: Record<string, string>;
  entry: string;
}
export type CliCommand = { kind: 'help' } | CliRunCommand | CliCompareCommand;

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

function isOneOf<T extends string>(values: readonly T[], raw: string): raw is T {
  return (values as readonly string[]).includes(raw);
}

const RUN_ONLY = [
  'provider', 'model', 'effort', 'limit', 'include-all', 'runs', 'seed', 'chats-per-minute', 'concurrency',
] as const;

export function parseCliArgs(argv: readonly string[], context: CliContext): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: 'boolean', short: 'h' },
        provider: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        limit: { type: 'string' },
        'include-all': { type: 'string' },
        runs: { type: 'string' },
        seed: { type: 'string' },
        label: { type: 'string' },
        out: { type: 'string' },
        'chats-per-minute': { type: 'string' },
        concurrency: { type: 'string' },
        compare: { type: 'string' },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values;
  if (v.help) return { kind: 'help' };

  const toAbs = (p: string) => (isAbsolute(p) ? p : resolve(context.cwd, p));
  const env: Record<string, string> = { NODE_ENV: 'test' };
  if (v.out !== undefined) env.EVAL_OUT_DIR = toAbs(v.out);
  if (v.label !== undefined) env.EVAL_LABEL = v.label;

  if (v.compare !== undefined) {
    const extra = RUN_ONLY.filter((k) => v[k] !== undefined);
    if (extra.length > 0) {
      throw new CliUsageError(`--compare と一緒に ${extra.map((k) => `--${k}`).join(' ')} は指定できません`);
    }
    const dirs = v.compare.split(',').map((d) => d.trim()).filter((d) => d.length > 0);
    if (dirs.length < 2) throw new CliUsageError('--compare には run のディレクトリを 2 つ以上、カンマ区切りで指定してください');
    env.EVAL_COMPARE_DIRS = JSON.stringify(dirs.map(toAbs));
    return { kind: 'compare', env, entry: COMPARE_ENTRY };
  }

  if (v.provider === undefined) throw new CliUsageError('--provider を指定してください（gemini | openai | anthropic）');
  if (!isOneOf(PROVIDERS, v.provider)) {
    throw new CliUsageError(`--provider は gemini | openai | anthropic のいずれかです（"${v.provider}"）`);
  }
  const provider = v.provider;
  env.LLM_PROVIDER = provider;

  if (v.model === undefined || v.model.trim() === '') throw new CliUsageError('--model を指定してください');
  env.LLM_MODEL = v.model;
  if (v.effort !== undefined) {
    if (!isOneOf(EFFORTS, v.effort)) {
      throw new CliUsageError(`--effort は none | low | medium | high のいずれかです（"${v.effort}"）`);
    }
    env.LLM_EFFORT = v.effort;
  }

  env.EVAL_LIMIT = String(v.limit !== undefined ? parseLimit(v.limit) : DEFAULT_LIMIT);
  // 種類の名前の確かめは runConfig で行う（このファイルは問題セットを import しないため）
  if (v['include-all'] !== undefined) env.EVAL_INCLUDE_ALL = v['include-all'];
  env.EVAL_RUNS = String(v.runs !== undefined ? parsePositiveInt('--runs', v.runs) : DEFAULT_RUNS);
  if (v.seed !== undefined) env.EVAL_SEED = String(parsePositiveInt('--seed', v.seed));
  if (v['chats-per-minute'] !== undefined) {
    env.EVAL_CHATS_PER_MINUTE = String(parsePositiveInt('--chats-per-minute', v['chats-per-minute']));
  }
  if (v.concurrency !== undefined) env.EVAL_CONCURRENCY = String(parsePositiveInt('--concurrency', v.concurrency));
  return { kind: 'run', env, entry: RUN_ENTRY };
}

// ---- 子プロセスに渡す env ----

/** route の単価の変数（子プロセスにはこの名前では渡さない）。 */
export const PRICE_ENV_PREFIX = 'LLM_PRICE_';
/** LLM_PRICE_* を評価の単価（表に無いモデル用）として子プロセスに渡すときの名前の接頭辞。 */
export const CARRIED_PRICE_ENV_PREFIX = 'EVAL_LLM_PRICE_';
export const FAKE_PROVIDER_ENV = 'EVAL_FAKE_PROVIDER';
export const FAKE_PROVIDER_NOTICE = `偽の provider で実行します（親の環境変数 ${FAKE_PROVIDER_ENV}=1）。LLM は呼びません。`;

/** run の子プロセスで、未設定なら '0'（制限しない）にする chat の回数の制限の変数。 */
export const CHAT_RATE_LIMIT_ENVS = ['CHAT_RATE_LIMIT_PER_MINUTE', 'CHAT_RATE_LIMIT_PER_DAY'] as const;

export interface ChildEnv {
  env: Record<string, string>;
  /** stderr に出す注意（1 行ずつ）。 */
  notices: string[];
}

/**
 * 子プロセス（vitest）に渡す env を組み立てる。
 *  - 親の EVAL_* は外す（前の作業で export したままの値が黙って効かないように）。コマンドラインのオプションから
 *    作った値（command.env）だけを入れる。例外は EVAL_FAKE_PROVIDER で、親の値がちょうど '1' の run だけ通し、注意を出す。
 *  - LLM_PRICE_* は外す（route の見積りは評価では使わない）。評価の単価（表に無いモデル用）として
 *    EVAL_LLM_PRICE_* の名前に移して渡す（priceEnvForRunner が読み戻す）。表にあるモデルでは使われない。
 *  - それ以外（API キー・*_BASE_URL・GCP の変数・LLM_EFFORT など）はそのまま引き継ぐ。
 *  - run では、chat の来館者ごとの回数の制限（CHAT_RATE_LIMIT_PER_MINUTE / CHAT_RATE_LIMIT_PER_DAY）が未設定・空白なら
 *    '0'（制限しない）にする。評価の要求は Cookie を付けないので毎回新しい来館者として数えられ、上限には当たらないが、
 *    0 にしておけば 1 分の制限器に鍵をためず、来館者ごとの文書も書かない。
 *    評価の送信の速さは EVAL_CHATS_PER_MINUTE で抑えており、chat の route の回数の制限は評価で測るものではない。
 *    親で値を設定していれば、その値をそのまま使う（制限の挙動を評価の中で試したい場合）。
 */
export function buildChildEnv(
  command: CliRunCommand | CliCompareCommand,
  parentEnv: Record<string, string | undefined>,
): ChildEnv {
  const env: Record<string, string> = {};
  const notices: string[] = [];
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    if (key.startsWith(PRICE_ENV_PREFIX)) {
      if (command.kind === 'run' && value.trim() !== '') {
        env[CARRIED_PRICE_ENV_PREFIX + key.slice(PRICE_ENV_PREFIX.length)] = value;
      }
      continue;
    }
    if (key.startsWith('EVAL_')) {
      if (key === FAKE_PROVIDER_ENV && value === '1' && command.kind === 'run') {
        env[key] = value;
        notices.push(FAKE_PROVIDER_NOTICE);
      } else {
        dropped.push(key);
      }
      continue;
    }
    env[key] = value;
  }
  const ignored = dropped.filter((k) => !(k in command.env)).sort();
  if (ignored.length > 0) {
    notices.push(`環境変数 ${ignored.join(', ')} は引き継ぎません（オプションで指定してください）。`);
  }
  if (command.kind === 'run') {
    for (const key of CHAT_RATE_LIMIT_ENVS) {
      if ((env[key] ?? '').trim() === '') env[key] = '0';
    }
  }
  return { env: { ...env, ...command.env }, notices };
}

/**
 * 評価の単価の解決（prices.ts の resolvePrice）に渡す env。cli が EVAL_LLM_PRICE_* に移した値を LLM_PRICE_* に戻す。
 * vitest を直接起動した場合に備えて、LLM_PRICE_* があればそれも使う（移した値が優先）。
 */
export function priceEnvForRunner(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { COST_ESTIMATE_USD_JPY: env.COST_ESTIMATE_USD_JPY };
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith(PRICE_ENV_PREFIX)) out[key] = value;
  }
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith(CARRIED_PRICE_ENV_PREFIX)) out[PRICE_ENV_PREFIX + key.slice(CARRIED_PRICE_ENV_PREFIX.length)] = value;
  }
  return out;
}
