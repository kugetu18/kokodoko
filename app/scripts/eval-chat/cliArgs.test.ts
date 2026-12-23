import { describe, expect, it } from 'vitest';
import {
  COMPARE_ENTRY,
  CliUsageError,
  FAKE_PROVIDER_NOTICE,
  RUN_ENTRY,
  USAGE,
  buildChildEnv,
  parseCliArgs,
  priceEnvForRunner,
  type CliCompareCommand,
  type CliRunCommand,
} from './cliArgs';
import { resolvePrice } from './prices';

const ctx = { cwd: '/work/app', env: {} };

describe('parseCliArgs: run', () => {
  it('anthropic: --model は LLM_MODEL、--effort は LLM_EFFORT に写す。既定は limit 40・runs 1', () => {
    expect(parseCliArgs(['--provider', 'anthropic', '--model', 'claude-haiku-5-5', '--effort', 'low'], ctx)).toEqual({
      kind: 'run',
      entry: RUN_ENTRY,
      env: {
        NODE_ENV: 'test',
        LLM_PROVIDER: 'anthropic',
        LLM_MODEL: 'claude-haiku-5-5',
        LLM_EFFORT: 'low',
        EVAL_LIMIT: '40',
        EVAL_RUNS: '1',
      },
    });
  });

  it('すべてのオプションを写す（相対パスは cwd 基準で絶対パスにする）', () => {
    const cmd = parseCliArgs(
      ['--provider', 'openai', '--model', 'gpt-6-luna', '--runs', '3', '--limit', 'all', '--label', 'O0',
        '--out', 'tmp/out', '--chats-per-minute', '20', '--concurrency', '4', '--seed', '7',
        '--include-all', 'multilingual,none'],
      ctx,
    );
    expect(cmd).toMatchObject({
      kind: 'run',
      env: {
        LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', EVAL_RUNS: '3', EVAL_LIMIT: 'all', EVAL_LABEL: 'O0',
        EVAL_OUT_DIR: '/work/app/tmp/out', EVAL_CHATS_PER_MINUTE: '20', EVAL_CONCURRENCY: '4', EVAL_SEED: '7',
        EVAL_INCLUDE_ALL: 'multilingual,none',
      },
    });
    expect(cmd.kind === 'run' && 'LLM_EFFORT' in cmd.env).toBe(false);
  });

  it('gemini: ほかの社と同じく --model は LLM_MODEL、--effort は LLM_EFFORT に写す', () => {
    expect(parseCliArgs(['--provider', 'gemini', '--model', 'gemini-2.5-flash', '--effort', 'low'], ctx)).toEqual({
      kind: 'run',
      entry: RUN_ENTRY,
      env: {
        NODE_ENV: 'test',
        LLM_PROVIDER: 'gemini',
        LLM_MODEL: 'gemini-2.5-flash',
        LLM_EFFORT: 'low',
        EVAL_LIMIT: '40',
        EVAL_RUNS: '1',
      },
    });
  });

  it('gemini でも --model は必須（環境の LLM_MODEL では代えない）、不正な --effort は拒否する', () => {
    expect(() => parseCliArgs(['--provider', 'gemini'], { cwd: '/', env: { LLM_MODEL: 'gemini-2.5-flash' } })).toThrow(/--model/);
    expect(() => parseCliArgs(['--provider', 'gemini', '--model', 'gemini-2.5-flash', '--effort', 'xhigh'], ctx)).toThrow(
      CliUsageError,
    );
  });

  it.each([
    ['provider なし', ['--model', 'x']],
    ['不明な provider', ['--provider', 'mistral', '--model', 'x']],
    ['model なし', ['--provider', 'anthropic']],
    ['不正な effort', ['--provider', 'anthropic', '--model', 'x', '--effort', 'xhigh']],
    ['runs が 0', ['--provider', 'anthropic', '--model', 'x', '--runs', '0']],
    ['limit が数でない', ['--provider', 'anthropic', '--model', 'x', '--limit', 'ten']],
    ['concurrency が小数', ['--provider', 'anthropic', '--model', 'x', '--concurrency', '1.5']],
    ['不明なオプション', ['--provider', 'anthropic', '--model', 'x', '--verbose']],
  ])('%s は CliUsageError', (_label, argv) => {
    expect(() => parseCliArgs(argv, ctx)).toThrow(CliUsageError);
  });
});

describe('parseCliArgs: compare と help', () => {
  it('--compare はカンマ区切りを絶対パスの JSON 配列にする', () => {
    expect(parseCliArgs(['--compare', 'eval-results/a, /abs/b', '--out', 'cmp'], ctx)).toEqual({
      kind: 'compare',
      entry: COMPARE_ENTRY,
      env: {
        NODE_ENV: 'test',
        EVAL_OUT_DIR: '/work/app/cmp',
        EVAL_COMPARE_DIRS: JSON.stringify(['/work/app/eval-results/a', '/abs/b']),
      },
    });
  });

  it('--compare は 2 つ以上。run のオプションとは一緒に使えない', () => {
    expect(() => parseCliArgs(['--compare', 'a'], ctx)).toThrow(/2 つ以上/);
    expect(() => parseCliArgs(['--compare', 'a,b', '--provider', 'gemini'], ctx)).toThrow(/--provider/);
    expect(() => parseCliArgs(['--compare', 'a,b', '--include-all', 'none'], ctx)).toThrow(/--include-all/);
  });

  it('--help', () => {
    expect(parseCliArgs(['--help'], ctx)).toEqual({ kind: 'help' });
    expect(parseCliArgs(['-h'], ctx)).toEqual({ kind: 'help' });
    expect(USAGE).toContain('--compare');
    // 名前を挙げたときだけ選ぶ種類は、使い方に名前が無いと指定できない
    for (const name of ['foreignNone', 'foreignPlace', 'nonPlace', 'groundedFact']) expect(USAGE).toContain(name);
  });
});

describe('buildChildEnv（子プロセスに渡す env）', () => {
  const run = (argv: string[]) => parseCliArgs(argv, ctx) as CliRunCommand;
  const haiku = () => run(['--provider', 'anthropic', '--model', 'claude-haiku-5-5', '--limit', '3']);

  it('コマンドラインで指定されなかった EVAL_* は外し、ほかの変数（キー・接続先・LLM_EFFORT）は引き継ぐ', () => {
    const parent = {
      PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://proxy.example', LLM_EFFORT: 'low',
      EVAL_SEED: '7', EVAL_SPOT_COUNT: '10', EVAL_CHATS_PER_MINUTE: '99', EVAL_CONCURRENCY: '9', EVAL_OUT_DIR: '/old',
      EVAL_LABEL: 'old', EVAL_LIMIT: '200', EVAL_COMPARE_DIRS: '[]', UNSET: undefined,
    };
    const { env, notices } = buildChildEnv(haiku(), parent);
    expect(env).toEqual({
      PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://proxy.example', LLM_EFFORT: 'low',
      NODE_ENV: 'test', LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', EVAL_LIMIT: '3', EVAL_RUNS: '1',
      CHAT_RATE_LIMIT_PER_MINUTE: '0', CHAT_RATE_LIMIT_PER_DAY: '0',
    });
    // EVAL_LIMIT はオプション（既定値を含む）で上書きされるので、引き継がない旨の注意には含めない
    expect(notices).toEqual([
      '環境変数 EVAL_CHATS_PER_MINUTE, EVAL_COMPARE_DIRS, EVAL_CONCURRENCY, EVAL_LABEL, EVAL_OUT_DIR, EVAL_SEED, EVAL_SPOT_COUNT は引き継ぎません（オプションで指定してください）。',
    ]);
  });

  it('オプションで指定した値は env に入る（親の同名の変数より優先）', () => {
    const cmd = run(['--provider', 'openai', '--model', 'gpt-6-luna', '--seed', '5', '--label', 'new', '--out', 'o']);
    const { env, notices } = buildChildEnv(cmd, { EVAL_SEED: '7', EVAL_LABEL: 'old' });
    expect(env).toMatchObject({ EVAL_SEED: '5', EVAL_LABEL: 'new', EVAL_OUT_DIR: '/work/app/o' });
    expect(notices).toEqual([]);
  });

  it('EVAL_FAKE_PROVIDER は親の値がちょうど 1 の run だけ通し、偽の provider で実行する旨を出す', () => {
    const on = buildChildEnv(haiku(), { EVAL_FAKE_PROVIDER: '1' });
    expect(on.env.EVAL_FAKE_PROVIDER).toBe('1');
    expect(on.notices).toEqual([FAKE_PROVIDER_NOTICE]);
    expect(FAKE_PROVIDER_NOTICE).toContain('偽の provider で実行');

    for (const value of ['true', 'yes', ' 1', '0', '']) {
      const off = buildChildEnv(haiku(), { EVAL_FAKE_PROVIDER: value });
      expect(off.env).not.toHaveProperty('EVAL_FAKE_PROVIDER');
      expect(off.notices).toEqual([expect.stringContaining('EVAL_FAKE_PROVIDER は引き継ぎません')]);
    }
    expect(buildChildEnv(haiku(), {}).env).not.toHaveProperty('EVAL_FAKE_PROVIDER');

    const compare = parseCliArgs(['--compare', 'a,b'], ctx) as CliCompareCommand;
    expect(buildChildEnv(compare, { EVAL_FAKE_PROVIDER: '1' }).env).not.toHaveProperty('EVAL_FAKE_PROVIDER');
  });

  it('run では chat の回数の制限が未設定・空白なら 0（制限しない）を入れ、親で設定した値はそのまま使う', () => {
    expect(buildChildEnv(haiku(), {}).env).toMatchObject({ CHAT_RATE_LIMIT_PER_MINUTE: '0', CHAT_RATE_LIMIT_PER_DAY: '0' });
    expect(buildChildEnv(haiku(), { CHAT_RATE_LIMIT_PER_MINUTE: '', CHAT_RATE_LIMIT_PER_DAY: '  ' }).env).toMatchObject({
      CHAT_RATE_LIMIT_PER_MINUTE: '0', CHAT_RATE_LIMIT_PER_DAY: '0',
    });
    const set = buildChildEnv(haiku(), { CHAT_RATE_LIMIT_PER_MINUTE: '5', CHAT_RATE_LIMIT_PER_DAY: undefined });
    expect(set.env).toMatchObject({ CHAT_RATE_LIMIT_PER_MINUTE: '5', CHAT_RATE_LIMIT_PER_DAY: '0' });
    expect(set.notices).toEqual([]);

    // compare は chat を呼ばないので入れない
    const compare = parseCliArgs(['--compare', 'a,b'], ctx) as CliCompareCommand;
    const compareEnv = buildChildEnv(compare, {}).env;
    expect(compareEnv).not.toHaveProperty('CHAT_RATE_LIMIT_PER_MINUTE');
    expect(compareEnv).not.toHaveProperty('CHAT_RATE_LIMIT_PER_DAY');
  });

  it('LLM_PRICE_* は子プロセスに渡さず（route では使わない）、評価の単価用に EVAL_LLM_PRICE_* として渡す', () => {
    const parent = {
      LLM_PRICE_INPUT_PER_M_USD: '0.3', LLM_PRICE_OUTPUT_PER_M_USD: '2.5', LLM_PRICE_CACHED_INPUT_PER_M_USD: '',
      COST_ESTIMATE_USD_JPY: '140', EVAL_LLM_PRICE_INPUT_PER_M_USD: '99',
    };
    const { env } = buildChildEnv(haiku(), parent);
    expect(Object.keys(env).filter((k) => k.startsWith('LLM_PRICE_'))).toEqual([]);
    expect(env).toMatchObject({ EVAL_LLM_PRICE_INPUT_PER_M_USD: '0.3', EVAL_LLM_PRICE_OUTPUT_PER_M_USD: '2.5', COST_ESTIMATE_USD_JPY: '140' });
    expect(env).not.toHaveProperty('EVAL_LLM_PRICE_CACHED_INPUT_PER_M_USD');

    // 子プロセス側: 表にあるモデル（Haiku）は表の単価、表に無いモデルは渡された単価
    const priceEnv = priceEnvForRunner(env);
    expect(priceEnv).toMatchObject({ LLM_PRICE_INPUT_PER_M_USD: '0.3', LLM_PRICE_OUTPUT_PER_M_USD: '2.5', COST_ESTIMATE_USD_JPY: '140' });
    expect(resolvePrice('claude-haiku-5-5', priceEnv)).toMatchObject({ source: 'table', price: { inputPerMUsd: 0.1, outputPerMUsd: 0.5 }, usdJpy: 140 });
    expect(resolvePrice('mystery', priceEnv)).toMatchObject({ source: 'env', price: { inputPerMUsd: 0.3, outputPerMUsd: 2.5 } });

    // compare では単価を使わないので渡さない
    const compare = parseCliArgs(['--compare', 'a,b'], ctx) as CliCompareCommand;
    expect(Object.keys(buildChildEnv(compare, parent).env).filter((k) => k.includes('PRICE'))).toEqual([]);
  });
});
