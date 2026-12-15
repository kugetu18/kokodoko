/**
 * プロンプトキャッシュの共通部分（OpenAI の `prompt_cache_key`、Anthropic のログ用の `ref`）。
 * SDK を import しない純関数。
 */
import { createHash } from 'node:crypto';
import type { PrefixCacheStatus, TokenUsage } from './types';

/**
 * 前置の内容から作る短い参照。同じ（prefixKey・systemInstruction・text・model）なら常に同じ値で、
 * どれかが変われば別の値になる。形式は `pfx_` ＋ SHA-256 の先頭 32 桁（16 進）。内容そのものは含まない。
 */
export function buildPrefixRef(
  prefixKey: string,
  systemInstruction: string | undefined,
  text: string,
  model: string,
): string {
  const digest = createHash('sha256')
    .update([model, prefixKey, systemInstruction ?? '', text].join('\0'), 'utf8')
    .digest('hex');
  return `pfx_${digest.slice(0, 32)}`;
}

/**
 * usage からキャッシュの状態を推定する。読み > 0 なら hit、書き > 0 なら created、どちらも 0 なら failed。
 * usage が取得できないときも確認できないので failed とする。
 */
export function inferPrefixCacheStatus(usage: TokenUsage | null | undefined): PrefixCacheStatus {
  if (!usage) return 'failed';
  if (usage.cachedInputTokens > 0) return 'hit';
  if ((usage.cacheWriteInputTokens ?? 0) > 0) return 'created';
  return 'failed';
}
