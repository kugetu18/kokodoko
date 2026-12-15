import { describe, expect, it } from 'vitest';
import { buildRunId, formatRunTimestamp, readRunConfig } from './runConfig';

const date = new Date('2026-10-14T05:30:12.345Z');

describe('runId', () => {
  it('<UTC 日時>_<seed|real>_<KNOWLEDGE_SEARCH>', () => {
    expect(formatRunTimestamp(date)).toBe('20261014T053012Z');
    expect(buildRunId({ date, real: false, knowledgeSearch: 'memory' })).toBe('20261014T053012Z_seed_memory');
    expect(buildRunId({ date, real: true, knowledgeSearch: 'hybrid/x y' })).toBe('20261014T053012Z_real_hybrid-x-y');
    expect(buildRunId({ date, real: true, knowledgeSearch: null })).toBe('20261014T053012Z_real_default');
  });
});

describe('readRunConfig', () => {
  it('seed あり: BLOB_STORE=memory で、既定は全問・出力は <appDir>/eval-results/knowledge/<runId>', () => {
    const c = readRunConfig({ DATA_STORE: 'memory', BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'memory' }, date, '/app');
    expect(c).toMatchObject({
      real: false, limit: 'all', questionsPath: null, knowledgeSearch: 'memory', blobStore: 'memory', dataStore: 'memory', embeddingProvider: null,
      runId: '20261014T053012Z_seed_memory',
      outBase: '/app/eval-results',
      outDir: '/app/eval-results/knowledge/20261014T053012Z_seed_memory',
    });
  });

  it('seed あり: BLOB_STORE が memory 以外・未設定なら拒否する（実際の索引に合成データを書かない）', () => {
    expect(() => readRunConfig({ BLOB_STORE: 'gcs' }, date, '/app')).toThrow(/BLOB_STORE=memory/);
    expect(() => readRunConfig({}, date, '/app')).toThrow(/BLOB_STORE=memory/);
  });

  it('seed あり: DATA_STORE が memory 以外・未設定なら拒否する（hybrid の索引は DATA_STORE の先に書かれる）', () => {
    expect(() => readRunConfig({ BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'hybrid' }, date, '/app')).toThrow(/DATA_STORE=memory/);
    expect(() => readRunConfig({ DATA_STORE: 'firestore', BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'hybrid' }, date, '/app')).toThrow(/DATA_STORE=memory/);
    const c = readRunConfig({ DATA_STORE: 'memory', BLOB_STORE: 'memory', KNOWLEDGE_SEARCH: 'hybrid', EMBEDDING_PROVIDER: 'None' }, date, '/app');
    expect(c).toMatchObject({ knowledgeSearch: 'hybrid', dataStore: 'memory', embeddingProvider: 'none' });
  });

  it('--real: 質問のパスが必須で、BLOB_STORE は問わない', () => {
    expect(() => readRunConfig({ EVAL_KNOWLEDGE_REAL: '1' }, date, '/app')).toThrow(/--questions/);
    const c = readRunConfig(
      { EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/q.json', EVAL_KNOWLEDGE_LIMIT: '12', EVAL_OUT_DIR: '/out', BLOB_STORE: 'gcs', DATA_STORE: 'firestore' },
      date, '/app',
    );
    expect(c).toMatchObject({ real: true, limit: 12, questionsPath: '/q.json', blobStore: 'gcs', dataStore: 'firestore', outBase: '/out' });
    expect(c.outDir).toBe(`/out/knowledge/${c.runId}`);
  });

  it('不正な limit は throw', () => {
    expect(() => readRunConfig({ DATA_STORE: 'memory', BLOB_STORE: 'memory', EVAL_KNOWLEDGE_LIMIT: '0' }, date, '/app')).toThrow(/--limit/);
  });
});
