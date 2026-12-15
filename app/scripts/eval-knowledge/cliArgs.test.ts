import { describe, expect, it } from 'vitest';
import { CliUsageError, RUN_ENTRY, USAGE, buildChildEnv, parseCliArgs, type CliRunCommand } from './cliArgs';

const ctx = { cwd: '/work/app', env: {} };

function run(args: string[]): CliRunCommand {
  const cmd = parseCliArgs(args, ctx);
  if (cmd.kind !== 'run') throw new Error('run ではありません');
  return cmd;
}

describe('parseCliArgs', () => {
  it('引数なし: seed あり・全問', () => {
    expect(parseCliArgs([], ctx)).toEqual({
      kind: 'run', entry: RUN_ENTRY, real: false,
      env: { NODE_ENV: 'test', EVAL_KNOWLEDGE_LIMIT: 'all' },
    });
  });

  it('--help / -h', () => {
    expect(parseCliArgs(['--help'], ctx)).toEqual({ kind: 'help' });
    expect(parseCliArgs(['-h'], ctx)).toEqual({ kind: 'help' });
    expect(USAGE).toContain('npm run eval:knowledge');
    expect(USAGE).toContain('--real');
    expect(USAGE).toContain('--questions');
    expect(USAGE).toContain('--limit');
  });

  it('--limit は正の整数か all', () => {
    expect(run(['--limit', '12']).env.EVAL_KNOWLEDGE_LIMIT).toBe('12');
    expect(run(['--limit', 'ALL']).env.EVAL_KNOWLEDGE_LIMIT).toBe('all');
    expect(() => parseCliArgs(['--limit', '0'], ctx)).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--limit', 'x'], ctx)).toThrow(CliUsageError);
  });

  it('--real は --questions が必須で、相対パスは cwd 基準の絶対パスにする', () => {
    expect(() => parseCliArgs(['--real'], ctx)).toThrow(/--questions/);
    const cmd = run(['--real', '--questions', 'q/set.json', '--out', 'tmp']);
    expect(cmd.real).toBe(true);
    expect(cmd.env).toMatchObject({
      EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/work/app/q/set.json', EVAL_OUT_DIR: '/work/app/tmp',
    });
    expect(run(['--real', '--questions', '/abs/q.json']).env.EVAL_KNOWLEDGE_QUESTIONS).toBe('/abs/q.json');
  });

  it('--real なしの --questions と、未知のオプションは拒否する', () => {
    expect(() => parseCliArgs(['--questions', 'q.json'], ctx)).toThrow(/--real/);
    expect(() => parseCliArgs(['--provider', 'x'], ctx)).toThrow(CliUsageError);
    expect(() => parseCliArgs(['extra'], ctx)).toThrow(CliUsageError);
  });
});

describe('buildChildEnv', () => {
  it('親の EVAL_* は引き継がず、注意を出す。それ以外は引き継ぐ', () => {
    const { env, notices } = buildChildEnv(run(['--limit', '5']), { EVAL_KNOWLEDGE_LIMIT: '99', EVAL_OTHER: 'x', PATH: '/bin', BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'memory', DATA_STORE: 'memory' });
    expect(env.EVAL_KNOWLEDGE_LIMIT).toBe('5');
    expect(env.EVAL_OTHER).toBeUndefined();
    expect(env.PATH).toBe('/bin');
    expect(notices).toEqual([expect.stringContaining('EVAL_OTHER')]);
  });

  it('seed あり: DATA_STORE と BLOB_STORE は未設定なら memory、KNOWLEDGE_SEARCH は hybrid、EMBEDDING_PROVIDER は none にする', () => {
    const unset = buildChildEnv(run([]), {});
    expect(unset.env).toMatchObject({ DATA_STORE: 'memory', BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'hybrid', EMBEDDING_PROVIDER: 'none' });
    expect(unset.notices).toHaveLength(4);
    expect(unset.notices.join('\n')).toContain('DATA_STORE');
  });

  it('seed あり: 設定済みの値は変えない（memory 以外は実行側が拒否する）。空白だけは未設定とみなす', () => {
    const set = buildChildEnv(run([]), { DATA_STORE: 'firestore', BLOB_STORE: 'gcs', KNOWLEDGE_SEARCH: 'hybrid', EMBEDDING_PROVIDER: 'gemini' });
    expect(set.env).toMatchObject({ DATA_STORE: 'firestore', BLOB_STORE: 'gcs', KNOWLEDGE_SEARCH: 'hybrid', EMBEDDING_PROVIDER: 'gemini' });
    expect(set.notices).toEqual([]);
    expect(buildChildEnv(run([]), { DATA_STORE: ' ' }).env.DATA_STORE).toBe('memory');
  });

  it('seed あり: KNOWLEDGE_SEARCH=memory を明示したときは memory のまま。EMBEDDING_PROVIDER は補わない', () => {
    const { env } = buildChildEnv(run([]), { KNOWLEDGE_SEARCH: 'memory' });
    expect(env.KNOWLEDGE_SEARCH).toBe('memory');
    expect(env.EMBEDDING_PROVIDER).toBeUndefined();
  });

  it('USAGE: seed ありの既定（hybrid / none / DATA_STORE=memory）を説明する', () => {
    expect(USAGE).toContain('未設定なら hybrid');
    expect(USAGE).toContain('未設定なら none');
    expect(USAGE).toContain('DATA_STORE, BLOB_STORE');
  });

  it('--real: DATA_STORE / BLOB_STORE / KNOWLEDGE_SEARCH / EMBEDDING_PROVIDER は補わない', () => {
    const { env, notices } = buildChildEnv(run(['--real', '--questions', 'q.json']), {});
    expect(env.DATA_STORE).toBeUndefined();
    expect(env.EMBEDDING_PROVIDER).toBeUndefined();
    expect(env.BLOB_STORE).toBeUndefined();
    expect(env.KNOWLEDGE_SEARCH).toBeUndefined();
    expect(notices).toEqual([]);
  });
});
