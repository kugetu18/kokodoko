#!/usr/bin/env node
// knowledge:reindex の入口。引数を解釈して env（REINDEX_*）に写し、
// `vitest run --config vitest.reindex.config.mts` を子プロセスで起動する（eval-chat と同じ形）。
// 引数の解釈は cliArgs.ts（純関数。Node の型除去で読み込む。Node 22.18 以上）。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let cli;
try {
  cli = await import('./cliArgs.ts');
} catch (error) {
  process.stderr.write(
    `cliArgs.ts を読み込めません（Node 22.18 以上の型除去が必要です。現在 ${process.version}）: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

let command;
try {
  command = cli.parseCliArgs(process.argv.slice(2));
} catch (error) {
  if (error instanceof cli.CliUsageError) {
    process.stderr.write(`エラー: ${error.message}\n\n${cli.USAGE}`);
    process.exit(2);
  }
  throw error;
}

if (command.kind === 'help') {
  process.stdout.write(cli.USAGE);
  process.exit(0);
}

try {
  cli.assertForceAllowed(
    command.env.REINDEX_FORCE === '1',
    cli.resolveKnowledgeSearch(process.env),
    process.env.EMBEDDING_PROVIDER,
  );
} catch (error) {
  if (error instanceof cli.CliUsageError) {
    process.stderr.write(`エラー: ${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

const vitestBin = join(appDir, 'node_modules', 'vitest', 'vitest.mjs');
if (!existsSync(vitestBin)) {
  process.stderr.write(`vitest が見つかりません（${vitestBin}）。app/ で npm ci を実行してください。\n`);
  process.exit(1);
}

const childEnv = cli.buildChildEnv(command, process.env);
for (const notice of childEnv.notices) process.stderr.write(`[reindex] ${notice}\n`);

const child = spawn(
  process.execPath,
  [vitestBin, 'run', '--config', 'vitest.reindex.config.mts', command.entry],
  { cwd: appDir, env: childEnv.env, stdio: 'inherit' },
);
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
