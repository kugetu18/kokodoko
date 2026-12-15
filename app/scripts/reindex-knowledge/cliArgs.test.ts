import { describe, expect, it } from 'vitest';
import { CliUsageError, RUN_ENTRY, USAGE, assertForceAllowed, buildChildEnv, parseCliArgs, readReindexOptions, resolveKnowledgeSearch } from './cliArgs';

describe('parseCliArgs', () => {
  it('引数なしは書き込みありの全件。env は NODE_ENV=test だけ', () => {
    expect(parseCliArgs([])).toEqual({ kind: 'run', entry: RUN_ENTRY, env: { NODE_ENV: 'test' } });
  });

  it('--dry-run / --force / --area / --limit を REINDEX_* に写す', () => {
    expect(parseCliArgs(['--dry-run', '--force', '--area', 'a1', '--limit', '5'])).toEqual({
      kind: 'run',
      entry: RUN_ENTRY,
      env: { NODE_ENV: 'test', REINDEX_DRY_RUN: '1', REINDEX_FORCE: '1', REINDEX_AREA: 'a1', REINDEX_LIMIT: '5' },
    });
  });

  it('--help / -h は使い方', () => {
    expect(parseCliArgs(['--help'])).toEqual({ kind: 'help' });
    expect(parseCliArgs(['-h'])).toEqual({ kind: 'help' });
    expect(USAGE).toContain('--dry-run');
  });

  it.each([['0'], ['-1'], ['1.5'], ['abc'], ['']])('--limit %j は 1 以上の整数だけ', (raw) => {
    expect(() => parseCliArgs(['--limit', raw])).toThrow(CliUsageError);
  });

  it('知らないオプション・位置引数・空の --area は使い方の誤り', () => {
    expect(() => parseCliArgs(['--nope'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['x'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--area', ' '])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--area'])).toThrow(CliUsageError);
  });
});

describe('buildChildEnv', () => {
  it('親の REINDEX_* は外し、オプション由来の値だけ入れる。それ以外は引き継ぐ', () => {
    const command = { env: { NODE_ENV: 'test', REINDEX_DRY_RUN: '1' } };
    const { env, notices } = buildChildEnv(command, {
      REINDEX_DRY_RUN: '0',
      REINDEX_FORCE: '1',
      GCS_BUCKET: 'b',
      EMBEDDING_MODEL: 'm',
      UNSET: undefined,
    });
    expect(env).toEqual({ GCS_BUCKET: 'b', EMBEDDING_MODEL: 'm', NODE_ENV: 'test', REINDEX_DRY_RUN: '1' });
    expect(notices).toEqual(['環境変数 REINDEX_FORCE は引き継ぎません（オプションで指定してください）。']);
  });

  it('捨てた変数がオプションで上書きされるなら注意は出さない', () => {
    const { notices } = buildChildEnv({ env: { REINDEX_FORCE: '1' } }, { REINDEX_FORCE: '1' });
    expect(notices).toEqual([]);
  });
});

describe('readReindexOptions', () => {
  it('parseCliArgs が書いた env から指定を戻す', () => {
    const cmd = parseCliArgs(['--dry-run', '--area', 'a1', '--limit', '3']);
    if (cmd.kind !== 'run') throw new Error('run のはず');
    expect(readReindexOptions(cmd.env)).toEqual({ dryRun: true, force: false, areaId: 'a1', limit: 3 });
  });

  it('何も無ければ書き込みあり・全件', () => {
    expect(readReindexOptions({})).toEqual({ dryRun: false, force: false });
  });

  it('REINDEX_LIMIT が不正なら例外', () => {
    expect(() => readReindexOptions({ REINDEX_LIMIT: 'x' })).toThrow(CliUsageError);
  });
});

describe('--force は KNOWLEDGE_SEARCH=hybrid のときだけ', () => {
  it('resolveKnowledgeSearch: 未設定・空白は hybrid、小文字にする', () => {
    expect(resolveKnowledgeSearch({})).toBe('hybrid');
    expect(resolveKnowledgeSearch({ KNOWLEDGE_SEARCH: '  ' })).toBe('hybrid');
    expect(resolveKnowledgeSearch({ KNOWLEDGE_SEARCH: ' Vertex ' })).toBe('vertex');
  });

  it('hybrid 以外の --force は CliUsageError（cli.mjs は終了コード 2）。--force なしと hybrid は通る', () => {
    expect(() => assertForceAllowed(true, 'vertex')).toThrow(CliUsageError);
    expect(() => assertForceAllowed(true, 'memory')).toThrow(/KNOWLEDGE_SEARCH=hybrid/);
    expect(() => assertForceAllowed(true, 'hybrid')).not.toThrow();
    expect(() => assertForceAllowed(false, 'vertex')).not.toThrow();
  });

  it('--force と EMBEDDING_PROVIDER=none の組み合わせは CliUsageError（cli.mjs は終了コード 2）。未設定・gemini・--force なしは通る', () => {
    expect(() => assertForceAllowed(true, 'hybrid', 'none')).toThrow(CliUsageError);
    expect(() => assertForceAllowed(true, 'hybrid', ' None ')).toThrow(
      '--force は埋め込みを作り直すためのもの。EMBEDDING_PROVIDER=none では保存済みのベクトルを捨てるだけなので使えません',
    );
    expect(() => assertForceAllowed(true, 'hybrid', 'gemini')).not.toThrow();
    expect(() => assertForceAllowed(true, 'hybrid', undefined)).not.toThrow();
    expect(() => assertForceAllowed(false, 'hybrid', 'none')).not.toThrow();
  });

  it('USAGE に条件と dry-run の検証を書く', () => {
    expect(USAGE).toContain('KNOWLEDGE_SEARCH=hybrid のときだけ使える');
    expect(USAGE).toContain('設定は検証し');
  });
});
