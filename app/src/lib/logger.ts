/**
 * 構造化ロガー（Cloud Run の serverless container 規約準拠）。
 *
 * 方針: stdout に JSON 1 行で書き、Cloud Logging が `jsonPayload` として自動取り込みする。
 *   - `severity` フィールドは Cloud Run が認識して severity フィルタに反映される
 *   - `message` フィールドは Cloud Logging Explorer の summary 欄に出る
 *   - 残りの任意フィールドは jsonPayload にそのまま展開される
 *
 * 過去の実装では Cloud Logging API を直接叩いていたが gRPC 経路で書き込みが
 * 失敗するケースが発生（"Exception occurred in retry method ... undefined undefined: undefined"）。
 * Cloud Run の stdout は Cloud Logging に取り込まれるため、シンプルな stdout JSON 方式へ統一した。
 *
 * Cloud Logging Explorer での絞り込み例:
 *   resource.type="cloud_run_revision"
 *   resource.labels.service_name="kokodoko"
 *   jsonPayload.event=~"chat\\..*"
 *
 * 使い方:
 *   await logger.warn({ event: 'chat.tool_called', userMessage, areaId, ... });
 */

type Severity = 'INFO' | 'WARNING' | 'ERROR';

interface LogPayload {
  event: string;
  [key: string]: unknown;
}

// Promise を返す API は既存呼び出し側（await logger.info(...)）の互換のため維持。
// 実体は同期的な process.stdout.write。失敗しても呼び出し元は阻害しない。
async function write(severity: Severity, payload: LogPayload): Promise<void> {
  // Cloud Run が認識するキーは severity / message。
  // payload に同名キーが含まれても上書きで衝突しないよう、severity / message を先に置く。
  const entry: Record<string, unknown> = {
    severity,
    message: payload.event,
    ...payload,
  };
  try {
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  } catch (e) {
    // 通常は発生しないが、stdout 書き込みが失敗したケースのフォールバック
    console.error('[logger] stdout write failed:', e, payload);
  }
}

export const logger = {
  info: (payload: LogPayload) => write('INFO', payload),
  warn: (payload: LogPayload) => write('WARNING', payload),
  error: (payload: LogPayload) => write('ERROR', payload),
};
