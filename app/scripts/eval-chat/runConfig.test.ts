import { describe, expect, it } from 'vitest';
import { buildRunId, describeEndpoint, formatRunTimestamp, formatStartLine, readRunConfig } from './runConfig';

const date = new Date('2026-10-14T05:30:12.345Z');

describe('runId', () => {
  it('<UTC 日時>_<provider>_<model>_ef-<effort>_s<seed>', () => {
    expect(formatRunTimestamp(date)).toBe('20261014T053012Z');
    expect(buildRunId({ date, provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low', seed: 20261001 })).toBe(
      '20261014T053012Z_anthropic_claude-haiku-5-5_ef-low_s20261001',
    );
    expect(buildRunId({ date, provider: 'gemini', model: 'models/gemini 3.5', effort: 'medium', seed: 1 })).toBe(
      '20261014T053012Z_gemini_models-gemini-3.5_ef-medium_s1',
    );
  });
});

describe('readRunConfig', () => {
  it('anthropic: LLM_MODEL と LLM_EFFORT を読み、既定は limit 40・runs 1・毎分 12・並列 2', () => {
    const config = readRunConfig({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', LLM_EFFORT: 'none' }, date, '/app');
    expect(config).toMatchObject({
      provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'none', limit: 40, runs: 1, seed: 20261001,
      chatsPerMinute: 12, concurrency: 2, spotCount: 240, label: null, fakeProvider: false, includeAll: [],
      runId: '20261014T053012Z_anthropic_claude-haiku-5-5_ef-none_s20261001',
      outDir: '/app/eval-results/20261014T053012Z_anthropic_claude-haiku-5-5_ef-none_s20261001',
    });
  });

  it('gemini: ほかの社と同じく LLM_MODEL と LLM_EFFORT を読む（既定は毎分 15・並列 2）', () => {
    const config = readRunConfig({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-2.5-flash', LLM_EFFORT: 'low' }, date, '/app');
    expect(config).toMatchObject({
      provider: 'gemini', model: 'gemini-2.5-flash', effort: 'low', chatsPerMinute: 15, concurrency: 2,
      runId: '20261014T053012Z_gemini_gemini-2.5-flash_ef-low_s20261001',
    });
    expect(() => readRunConfig({ LLM_PROVIDER: 'gemini' }, date, '/app')).toThrow(/LLM_MODEL/);
    expect(() => readRunConfig({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-2.5-flash', LLM_EFFORT: 'xhigh' }, date, '/app')).toThrow(
      /LLM_EFFORT/,
    );
  });

  it('LLM_EFFORT が未設定（空白を含む）なら 3 社とも none と記録し、runId も ef-none', () => {
    const config = readRunConfig({ LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5' }, date, '/app');
    expect(config.effort).toBe('none');
    expect(config.runId).toBe('20261014T053012Z_anthropic_claude-haiku-5-5_ef-none_s20261001');
    expect(readRunConfig({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', LLM_EFFORT: '  ' }, date, '/app').effort).toBe('none');
    expect(readRunConfig({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-2.5-flash' }, date, '/app').effort).toBe('none');
  });

  it('EVAL_* を読む', () => {
    const config = readRunConfig(
      { LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', EVAL_LIMIT: 'all', EVAL_RUNS: '3', EVAL_SEED: '5', EVAL_LABEL: 'O1',
        EVAL_OUT_DIR: '/out', EVAL_CHATS_PER_MINUTE: '30', EVAL_CONCURRENCY: '3', EVAL_FAKE_PROVIDER: '1',
        EVAL_INCLUDE_ALL: 'multilingual,none' },
      date, '/app',
    );
    expect(config).toMatchObject({ limit: 'all', includeAll: ['multilingual', 'none'], runs: 3, seed: 5, label: 'O1', chatsPerMinute: 30, concurrency: 3, fakeProvider: true, effort: 'none' });
    expect(config.outDir).toBe(`/out/${config.runId}`);
  });

  it('不正な値は throw', () => {
    expect(() => readRunConfig({ LLM_PROVIDER: 'x', LLM_MODEL: 'm' }, date, '/app')).toThrow();
    expect(() => readRunConfig({ LLM_PROVIDER: 'openai' }, date, '/app')).toThrow(/LLM_MODEL/);
    expect(() => readRunConfig({ LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_EFFORT: 'max' }, date, '/app')).toThrow();
    expect(() => readRunConfig({ LLM_PROVIDER: 'openai', LLM_MODEL: 'm', EVAL_RUNS: '0' }, date, '/app')).toThrow();
    expect(() => readRunConfig({ LLM_PROVIDER: 'openai', LLM_MODEL: 'm', EVAL_INCLUDE_ALL: 'foreign' }, date, '/app')).toThrow(/foreign/);
  });
});

describe('接続先の表示', () => {
  it('*_BASE_URL が設定されていればホスト名だけ（利用者名・パス・クエリは出さない）、無ければ SDK の既定', () => {
    expect(describeEndpoint('anthropic', {})).toBe('SDK の既定');
    expect(describeEndpoint('anthropic', { ANTHROPIC_BASE_URL: '  ' })).toBe('SDK の既定');
    expect(describeEndpoint('anthropic', { ANTHROPIC_BASE_URL: 'https://user:secret@proxy.example.com:8443/v1?key=k' })).toBe(
      'proxy.example.com:8443（ANTHROPIC_BASE_URL）',
    );
    expect(describeEndpoint('openai', { OPENAI_BASE_URL: 'https://gw.example.net/openai', ANTHROPIC_BASE_URL: 'https://a.example' })).toBe(
      'gw.example.net（OPENAI_BASE_URL）',
    );
    expect(describeEndpoint('openai', { ANTHROPIC_BASE_URL: 'https://a.example' })).toBe('SDK の既定');
    expect(describeEndpoint('gemini', { ANTHROPIC_BASE_URL: 'https://a.example' })).toBe('SDK の既定');
    expect(describeEndpoint('anthropic', { ANTHROPIC_BASE_URL: 'not a url sk-ant-xxx' })).toBe('URL として解釈できない値（ANTHROPIC_BASE_URL）');
    expect(describeEndpoint('anthropic', { ANTHROPIC_BASE_URL: 'https://a.example' }, true)).toBe('偽の provider（通信しない）');
  });

  it('readRunConfig が endpoint を入れ、開始の 1 行に provider / model / effort と接続先を出す', () => {
    const config = readRunConfig(
      { LLM_PROVIDER: 'anthropic', LLM_MODEL: 'claude-haiku-5-5', LLM_EFFORT: 'low', ANTHROPIC_BASE_URL: 'https://proxy.example.com', ANTHROPIC_API_KEY: 'sk-ant-secret' },
      date, '/app',
    );
    expect(config.endpoint).toBe('proxy.example.com（ANTHROPIC_BASE_URL）');
    const line = formatStartLine(config);
    expect(line).toBe('[eval] 開始: anthropic / claude-haiku-5-5 / effort low、接続先 proxy.example.com（ANTHROPIC_BASE_URL）');
    expect(line).not.toContain('sk-ant');
  });
});
