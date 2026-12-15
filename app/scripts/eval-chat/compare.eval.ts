// vitest の入口（compare）。cli.mjs が --compare の値を EVAL_COMPARE_DIRS（JSON の配列）に写して起動する。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { buildCompareMarkdown, loadRun } from './compare';
import { writeCompareReport } from './report';
import { formatRunTimestamp } from './runConfig';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

it('eval-chat: compare', () => {
  const raw = process.env.EVAL_COMPARE_DIRS;
  if (!raw) throw new Error('EVAL_COMPARE_DIRS が未設定です（npm run eval:chat -- --compare <dir,...> で起動してください）');
  const dirs = JSON.parse(raw) as string[];
  const now = new Date();
  const outDir = process.env.EVAL_OUT_DIR?.trim() || join(appDir, 'eval-results', `compare_${formatRunTimestamp(now)}`);
  const markdown = buildCompareMarkdown(dirs.map(loadRun), { generatedAt: now });
  const path = writeCompareReport(outDir, markdown);
  process.stderr.write(`[eval] 比較: ${path}\n`);
});
