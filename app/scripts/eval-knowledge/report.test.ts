import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RESULT_JSON_SCHEMA_VERSION, buildResultJson, formatStderrSummary, pct, renderSummaryMd, writeReport } from './report';
import { readRunConfig } from './runConfig';
import { runEval, type RunQuestion } from './runner';
import { createMemoryKnowledgeSearch } from '@/lib/search/memory';

const now = new Date('2026-10-14T05:30:12Z');
const meta = { finishedAt: '2026-10-14T05:31:00.000Z', gitCommit: 'abc123', dataHash: 'deadbeef0000', docCount: 0 };

async function sampleResult() {
  const search = createMemoryKnowledgeSearch([
    { docId: 'd1', areaId: 'A', sourceKey: 'k1', score: 0.8 },
    { docId: 'd2', areaId: 'A', sourceKey: 'k2', score: 0.6 },
    { docId: 'd3', areaId: 'A', sourceKey: 'k3' },
  ]);
  const questions: RunQuestion[] = [
    { id: 'r1', text: 'ヒットする | 質問', areaId: 'A', expectedDocIds: ['d1'], category: 'hours' },
    { id: 'r2', text: '外れる質問', areaId: 'A', expectedDocIds: ['zz'], category: 'price' },
    { id: 'r3', text: '該当なしの質問', areaId: 'A', expectedDocIds: [], category: 'negative' },
  ];
  return runEval({ real: true, limit: 'all' }, { search, questions });
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('report', () => {
  it('summary.md: 全体・種類別・分布・足切りの表・外れた質問を含む', async () => {
    const config = readRunConfig({ EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/q.json', KNOWLEDGE_SEARCH: 'memory' }, now, '/app');
    const md = renderSummaryMd(config, await sampleResult(), meta);
    expect(md).toContain('# eval-knowledge: 20261014T053012Z_real_memory');
    expect(md).toContain('## 全体（正解のある質問）');
    expect(md).toContain('hit@3（目標 90.0%）');
    expect(md).toContain('未達');
    expect(md).toContain('## 種類別');
    expect(md).toContain('| 営業時間 |');
    expect(md).toContain('## スコアの分布');
    expect(md).toContain('## 最小スコア（足切り）を動かしたとき');
    expect(md).toContain('| 0.00 |');
    expect(md).toContain('| 1.00 |');
    expect(md).toContain('| 0.95 |');
    expect(md).toContain('足切り（score >= 最小スコア）のあとも score のある正解が残る質問の割合');
    expect(md).toContain('## hit@3 を外した質問（1 件）');
    expect(md).toContain('外れる質問');
    expect(md).toContain('## 該当なしの質問に返った文書（1 件）');
  });

  it('score が無いときは目安を出さず、summary.md と stderr に理由を出す', async () => {
    const config = readRunConfig({ EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/q.json' }, now, '/app');
    const search = createMemoryKnowledgeSearch([
      { docId: 'd1', areaId: 'A', sourceKey: 'k1' },
      { docId: 'd2', areaId: 'A', sourceKey: 'k2' },
    ]);
    const questions: RunQuestion[] = [{ id: 'r1', text: 'q', areaId: 'A', expectedDocIds: ['d1'], category: 'hours' }];
    const noScore = await runEval({ real: true, limit: 'all' }, { search: { ...search, search: async () => [{ docId: 'd1' }, { docId: 'd2' }] }, questions });
    expect(noScore.aggregate.suggestedMinScore).toBeNull();
    expect(renderSummaryMd(config, noScore, meta)).toContain('score が無いので目安は出せない（EMBEDDING_PROVIDER=none など）');
    expect(formatStderrSummary(noScore).join('\n')).toContain('score が無いので目安は出せない');
    expect(renderSummaryMd(config, noScore, meta)).not.toContain('目安: 正解の残存率が足切りなし');
  });

  it('表のセルの | はエスケープする', async () => {
    const config = readRunConfig({ EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/q.json' }, now, '/app');
    const result = await sampleResult();
    result.results[0] = { ...result.results[0], hit3: false, rank: null };
    expect(renderSummaryMd(config, result, meta)).toContain('ヒットする \\| 質問');
  });

  it('stderr の要約: 全体と種類別の hit@3、score の分位点、足切りの目安', async () => {
    const lines = formatStderrSummary(await sampleResult());
    expect(lines[0]).toContain('hit@1 50.0%');
    expect(lines[0]).toContain('hit@3 50.0%');
    expect(lines.join('\n')).toContain('営業時間: hit@3 100.0%');
    expect(lines.join('\n')).toContain('料金: hit@3 0.0%');
    expect(lines.join('\n')).toContain('最小スコアの目安');
    expect(lines.join('\n')).toMatch(/上位 3 件に score のある正解が入っている \d+ 件のうち、足切り後も score のある正解が残る割合/);
    expect(lines.every((l) => l.startsWith('[eval]'))).toBe(true);
  });

  it('writeReport は <outBase>/knowledge/<runId>/ に summary.md と result.json を書く', async () => {
    const outBase = mkdtempSync(join(tmpdir(), 'eval-knowledge-'));
    dirs.push(outBase);
    const config = readRunConfig({ EVAL_KNOWLEDGE_REAL: '1', EVAL_KNOWLEDGE_QUESTIONS: '/q.json', EVAL_OUT_DIR: outBase }, now, '/app');
    const result = await sampleResult();
    const written = writeReport(config, result, meta);
    expect(written.dir).toBe(join(outBase, 'knowledge', config.runId));
    expect(readFileSync(written.summaryMd, 'utf8')).toContain('# eval-knowledge');
    const json = JSON.parse(readFileSync(written.resultJson, 'utf8'));
    expect(json).toMatchObject({
      schemaVersion: RESULT_JSON_SCHEMA_VERSION,
      runId: config.runId,
      config: { real: true, limit: 'all', selectedCount: 3, totalQuestions: 3, gitCommit: 'abc123', dataHash: 'deadbeef0000' },
    });
    expect(json.results).toHaveLength(3);
    expect(json.aggregate.thresholds).toHaveLength(21);
    expect(buildResultJson(config, result, meta).aggregate.overall.count).toBe(2);
  });

  it('pct', () => {
    expect(pct(null)).toBe('-');
    expect(pct(0.9)).toBe('90.0%');
  });
});
