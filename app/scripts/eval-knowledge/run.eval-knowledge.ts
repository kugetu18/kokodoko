// vitest の入口。cli.mjs が env を写してから `vitest run --config vitest.eval-knowledge.config.mts` で起動する。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { getBlobStore } from '@/lib/blob';
import { getKnowledgeSearch } from '@/lib/search';
import { DOCS, QUESTIONS } from './dataset';
import { gitCommit, formatStderrSummary, writeReport } from './report';
import { readRunConfig } from './runConfig';
import { parseQuestionsJson, runEval, type RunQuestion } from './runner';

function embeddingNote(config: { embeddingProvider: string | null }): string {
  if (config.embeddingProvider === 'none') return '、EMBEDDING_PROVIDER=none（BM25 のみ）';
  if (config.embeddingProvider !== null) return `、EMBEDDING_PROVIDER=${config.embeddingProvider}`;
  return '';
}

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

it('eval-knowledge: run', async () => {
  const config = readRunConfig(process.env, new Date(), appDir);
  process.stderr.write(
    `[eval] ${config.runId}: ${config.real ? 'real（seed なし）' : 'seed あり'}、limit ${config.limit}、KNOWLEDGE_SEARCH=${config.knowledgeSearch ?? '既定'}${embeddingNote(config)}\n`,
  );

  let questions: RunQuestion[];
  let dataHash: string;
  if (config.real) {
    const raw = readFileSync(config.questionsPath as string, 'utf8');
    questions = parseQuestionsJson(raw);
    dataHash = createHash('sha256').update(raw).digest('hex').slice(0, 12);
  } else {
    questions = QUESTIONS.map((q) => ({ ...q }));
    dataHash = createHash('sha256').update(JSON.stringify([DOCS, QUESTIONS])).digest('hex').slice(0, 12);
  }

  // 取得口は関数の中で呼ぶ（env の検証が最初の呼び出しで行われる）
  const search = getKnowledgeSearch();
  const result = await runEval(
    { real: config.real, limit: config.limit },
    {
      search,
      ...(config.real ? {} : { blob: getBlobStore(), docs: DOCS }),
      questions,
      progress: (line) => process.stderr.write(`${line}\n`),
    },
  );

  const meta = {
    finishedAt: new Date().toISOString(),
    gitCommit: gitCommit(appDir),
    dataHash,
    docCount: config.real ? 0 : DOCS.length,
  };
  const written = writeReport(config, result, meta);
  for (const line of formatStderrSummary(result)) process.stderr.write(`${line}\n`);
  process.stderr.write(`[eval] 出力: ${written.dir}\n[eval] 要約: ${written.summaryMd}\n`);
});
