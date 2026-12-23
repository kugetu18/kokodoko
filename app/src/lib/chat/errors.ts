// ログ出力用にエラー値をレコードへ整形する。

// cause をたどって整形する深さの上限。ログ 1 件が大きくなりすぎないようにする。
const MAX_CAUSE_DEPTH = 5;

export function formatError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) return formatErrorRecord(error, 0, new Set());
  return { raw: String(error) };
}

// Error は JSON にすると空のオブジェクトになるので、cause の Error も同じ形のレコードにする。
// 深さの上限を超えた分と、循環して同じ Error に戻る分は、名前と文言の文字列にして打ち切る。
function formatErrorRecord(error: Error, depth: number, ancestors: Set<Error>): Record<string, unknown> {
  ancestors.add(error);
  let cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    cause =
      depth >= MAX_CAUSE_DEPTH || ancestors.has(cause)
        ? String(cause)
        : formatErrorRecord(cause, depth + 1, ancestors);
  }
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    cause,
  };
}
