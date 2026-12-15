/**
 * ログの照会手段が無いとき（LOG_QUERY=none）の ChatLogQuery。
 *
 * 全メソッドが { supported: false } を返す。空配列は返さない（「0 件」と区別するため）。
 * 環境変数も SDK も触らないので、どの環境でも生成できる。
 */
import type { ChatLogQuery } from './types';

export function createNoneChatLogQuery(): ChatLogQuery {
  const unsupported = async () => ({ supported: false as const });
  return {
    recentChats: unsupported,
    noHitChats: unsupported,
    errorChats: unsupported,
    countChats: unsupported,
  };
}
