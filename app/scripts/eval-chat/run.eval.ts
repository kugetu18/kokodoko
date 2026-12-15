// vitest の入口（run）。cli.mjs が env を写してから `vitest run --config vitest.eval.config.mts` で起動する。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { priceEnvForRunner } from './cliArgs';
import { writeRunReport } from './report';
import { readRunConfig } from './runConfig';
import { runEval } from './runner';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

it('eval-chat: run', async () => {
  const config = readRunConfig(process.env, new Date(), appDir);
  process.stderr.write(
    `[eval] ${config.runId}: limit ${config.limit}、runs ${config.runs}${config.fakeProvider ? '（偽の provider）' : ''}\n`,
  );
  // 開始の 1 行（provider / model / effort と接続先）は runEval が progress に出す
  const result = await runEval(config, {
    progress: (line) => process.stderr.write(`${line}\n`),
    // 単価: 表にあるモデルは表の単価。表に無いモデルだけ、cli が EVAL_LLM_PRICE_* に移した LLM_PRICE_* を使う
    env: priceEnvForRunner(process.env),
  });
  const written = writeRunReport(config.outDir, result, { repoDir: appDir });
  process.stderr.write(`[eval] 出力: ${written.dir}\n[eval] 要約: ${written.summaryMd}\n`);
  if (result.aborted) {
    throw new Error(`run を中止しました: ${result.aborted}（途中までの結果: ${written.dir}）`);
  }
});
